import { onLangChange, t } from '../i18n';

/**
 * Widget do assistente: botão flutuante no canto + janela de chat.
 *
 * - Fala com o Worker em POST /api/agent ({ prompt } → { text }).
 * - Enquanto espera: indicador de "digitando" (três pontos).
 * - A resposta aparece letra por letra (efeito máquina de escrever);
 *   clicar na mensagem mostra tudo de uma vez.
 * - Com "reduzir movimento" ligado no sistema, a resposta aparece inteira.
 */

type Msg = { role: 'user' | 'bot'; text: string };

const MAX_INPUT = 500; // o Worker também deveria limitar (protege a cota da API)
const HISTORY_TURNS = 6; // últimas mensagens mandadas junto, para o modelo lembrar a conversa
const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)').matches;

export function initAssistant(): void {
  const root = document.createElement('div');
  root.className = 'chat';
  root.innerHTML = `
    <section class="chat-panel" id="chat-panel" role="dialog" aria-labelledby="chat-title" hidden>
      <header class="chat-head">
        <span class="chat-avatar" aria-hidden="true"><i></i></span>
        <div class="chat-id">
          <strong class="chat-title mono" id="chat-title" data-i18n="chat.title"></strong>
          <span class="chat-status mono" data-i18n="chat.status"></span>
        </div>
        <button type="button" class="chat-x" data-chat-close data-i18n-attr="aria-label:chat.close">×</button>
      </header>
      <ol class="chat-log" data-chat-log aria-live="polite"></ol>
      <div class="chat-suggest" data-chat-suggest></div>
      <form class="chat-form" data-chat-form>
        <textarea rows="1" maxlength="${MAX_INPUT}" data-chat-input data-i18n-attr="placeholder:chat.placeholder;aria-label:chat.placeholder"></textarea>
        <button type="submit" class="chat-send" data-i18n-attr="aria-label:chat.send" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h14M12 5l7 7-7 7" /></svg>
        </button>
      </form>
    </section>
    <button type="button" class="chat-fab mono" aria-expanded="false" aria-controls="chat-panel" data-i18n-attr="aria-label:chat.open">
      <span class="chat-fab-ico" aria-hidden="true">&gt;<b>_</b></span><span class="chat-fab-label" data-i18n="chat.fab"></span>
    </button>`;
  document.body.append(root);

  const $ = <T extends Element>(sel: string) => root.querySelector<T>(sel)!;
  const panel = $<HTMLElement>('.chat-panel');
  const fab = $<HTMLButtonElement>('.chat-fab');
  const log = $<HTMLOListElement>('[data-chat-log]');
  const suggest = $<HTMLElement>('[data-chat-suggest]');
  const form = $<HTMLFormElement>('[data-chat-form]');
  const input = $<HTMLTextAreaElement>('[data-chat-input]');
  const send = $<HTMLButtonElement>('.chat-send');

  const history: Msg[] = [];
  let busy = false;
  let greeted = false;

  // ---------- textos (e troca de idioma) ----------
  const applyText = () => {
    root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => (el.textContent = t(el.dataset.i18n as never)));
    root.querySelectorAll<HTMLElement>('[data-i18n-attr]').forEach((el) => {
      for (const pair of el.dataset.i18nAttr!.split(';')) {
        const [attr, key] = pair.split(':');
        el.setAttribute(attr, t(key as never));
      }
    });
    fab.setAttribute('aria-label', panel.hidden ? t('chat.open') : t('chat.close'));
    renderSuggestions();
  };

  function renderSuggestions(): void {
    suggest.replaceChildren();
    if (history.some((m) => m.role === 'user')) return; // some depois da primeira pergunta
    for (const key of ['chat.s1', 'chat.s2', 'chat.s3'] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chat-chip mono';
      b.textContent = t(key);
      b.addEventListener('click', () => void ask(t(key)));
      suggest.append(b);
    }
  }

  // ---------- abrir / fechar ----------
  const setOpen = (open: boolean) => {
    panel.hidden = !open;
    root.classList.toggle('open', open);
    fab.setAttribute('aria-expanded', String(open));
    fab.setAttribute('aria-label', open ? t('chat.close') : t('chat.open'));
    if (open) {
      if (!greeted) {
        greeted = true;
        void typeBot(t('chat.hello'), false);
      }
      requestAnimationFrame(() => input.focus());
    }
  };
  fab.addEventListener('click', () => setOpen(!root.classList.contains('open')));
  $('[data-chat-close]').addEventListener('click', () => {
    setOpen(false);
    fab.focus();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) {
      setOpen(false);
      fab.focus();
    }
  });

  // ---------- mensagens ----------
  const scrollDown = () => (log.scrollTop = log.scrollHeight);

  function bubble(role: Msg['role']): HTMLLIElement {
    const li = document.createElement('li');
    li.className = `chat-msg chat-${role}`;
    log.append(li);
    scrollDown();
    return li;
  }

  /** "digitando…": três pontos pulando até a resposta chegar. */
  function showTyping(): () => void {
    const li = bubble('bot');
    li.classList.add('chat-typing');
    li.innerHTML = `<span class="chat-sr"></span><i></i><i></i><i></i>`;
    li.querySelector('.chat-sr')!.textContent = t('chat.typing');
    return () => li.remove();
  }

  /**
   * Máquina de escrever: revela o texto aos poucos. A velocidade se ajusta ao
   * tamanho, para nenhuma resposta levar mais que ~2,5 s. Clique pula para o fim.
   */
  function typeBot(text: string, remember = true, error = false): Promise<void> {
    if (remember) history.push({ role: 'bot', text });
    const li = bubble('bot');
    if (error) li.classList.add('chat-error');
    if (REDUCED_MOTION) {
      li.textContent = text;
      scrollDown();
      return Promise.resolve();
    }
    li.classList.add('chat-writing');
    const chars = [...text]; // respeita emoji e acentos compostos
    const perFrame = Math.max(1, Math.ceil(chars.length / 150)); // ~150 quadros ≈ 2,5 s
    let i = 0;
    return new Promise((done) => {
      const finish = () => {
        i = chars.length;
      };
      li.addEventListener('click', finish, { once: true });
      const step = () => {
        // pausa curta depois de pontuação deixa o ritmo mais natural
        const prev = chars[i - 1];
        const pause = prev && '.!?\n'.includes(prev) && i < chars.length && Math.random() < 0.5;
        if (!pause) i = Math.min(chars.length, i + perFrame);
        li.textContent = chars.slice(0, i).join('');
        scrollDown();
        if (i < chars.length) requestAnimationFrame(step);
        else {
          li.classList.remove('chat-writing');
          li.removeEventListener('click', finish);
          done();
        }
      };
      requestAnimationFrame(step);
    });
  }

  /** Monta o prompt com o fim da conversa, para o modelo entender perguntas como "e esse outro?". */
  function buildPrompt(question: string): string {
    const past = history.slice(-HISTORY_TURNS);
    if (!past.length) return question;
    const lines = past.map((m) => `${m.role === 'user' ? 'Visitante' : 'Assistente'}: ${m.text}`);
    return `Conversa até agora:\n${lines.join('\n')}\n\nNova pergunta do visitante: ${question}`;
  }

  async function ask(raw: string): Promise<void> {
    const question = raw.trim().slice(0, MAX_INPUT);
    if (!question || busy) return;
    busy = true;
    root.classList.add('busy');
    input.value = '';
    autosize();

    const prompt = buildPrompt(question);
    history.push({ role: 'user', text: question });
    bubble('user').textContent = question;
    renderSuggestions();

    const hideTyping = showTyping();
    try {
      const res = await fetch('/api/agent', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { text } = (await res.json()) as { text?: string };
      if (!text?.trim()) throw new Error('resposta vazia');
      hideTyping();
      await typeBot(text.trim());
    } catch (err) {
      console.warn('assistente: falhou', err);
      hideTyping();
      await typeBot(t('chat.error'), false, true);
    } finally {
      busy = false;
      root.classList.remove('busy');
      updateSend();
      input.focus();
    }
  }

  // ---------- campo de texto ----------
  const updateSend = () => (send.disabled = busy || !input.value.trim());
  const autosize = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
    updateSend();
  };
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    // Enter envia; Shift+Enter quebra linha
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void ask(input.value);
  });

  applyText();
  onLangChange(applyText);
}
