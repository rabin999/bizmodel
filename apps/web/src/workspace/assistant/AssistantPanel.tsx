/**
 * The right-hand assistant panel: a plain chat with the AI provider the user set up. Clearly
 * labelled as such: it cannot read or change the model yet (agent tools are later Phase 3 work).
 * Without a provider it says so and offers the settings form.
 */
import { useRef, useState } from 'react';
import { useStrings } from '../../i18n';
import { Icon } from '../Icon';
import {
  chat,
  clearSettings,
  isConfigured,
  loadSettings,
  PRESETS,
  saveSettings,
  type ChatMessage,
  type PresetId,
  type ProviderSettings,
} from './provider';

interface Props {
  /** What the assistant is told about the open project (its name and process names). */
  readonly context: string;
  readonly onClose: () => void;
  /** Injected in tests. */
  readonly fetchImpl?: typeof fetch | undefined;
}

export function AssistantPanel({ context, onClose, fetchImpl }: Props): React.JSX.Element {
  const S = useStrings();
  const [settings, setSettings] = useState<ProviderSettings | null>(() => loadSettings());
  const [editing, setEditing] = useState(false);
  const [messages, setMessages] = useState<readonly ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const configured = isConfigured(settings);

  async function send(): Promise<void> {
    const text = draft.trim();
    if (text === '' || !configured || pending) return;
    const history = [...messages, { role: 'user' as const, content: text }];
    setMessages(history);
    setDraft('');
    setError(null);
    setPending(true);
    abort.current = new AbortController();
    try {
      const system: ChatMessage = { role: 'system', content: S.ws.assistant.systemPrompt(context) };
      const reply = await chat(settings, [system, ...history], { ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }), signal: abort.current.signal });
      setMessages([...history, { role: 'assistant', content: reply }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(false);
      abort.current = null;
    }
  }

  return (
    <aside className="ws-assistant" aria-label={S.ws.assistant.title}>
      <header className="ws-panel-head">
        <span className="ws-panel-title"><Icon name="chat" />{S.ws.assistant.title}</span>
        <span className="ws-panel-actions">
          <button type="button" className="ws-icon-button" aria-label={S.ws.assistant.settings} title={S.ws.assistant.settings}
            aria-pressed={editing} onClick={() => setEditing((v) => !v)}><Icon name="settings" /></button>
          <button type="button" className="ws-icon-button" aria-label={S.ws.assistant.hide} title={S.ws.assistant.hide} onClick={onClose}><Icon name="close" /></button>
        </span>
      </header>
      <p className="ws-note ws-small">{S.ws.assistant.label}</p>

      {editing || !configured
        ? (editing
          ? <ProviderForm initial={settings} onSaved={(s) => { setSettings(s); setEditing(false); }}
              onRemoved={() => { clearSettings(); setSettings(null); setEditing(false); }} onCancel={() => setEditing(false)} />
          : (
            <div className="ws-empty" role="status">
              <p className="ws-empty-title">{S.ws.assistant.noProviderTitle}</p>
              <p className="ws-empty-text">{S.ws.assistant.noProviderText}</p>
              <button type="button" className="ws-button" onClick={() => setEditing(true)}>{S.ws.assistant.setUp}</button>
            </div>
          ))
        : (
          <>
            <p className="ws-muted ws-small">{S.ws.assistant.using(settings.model, settings.baseUrl)}</p>
            <ol className="ws-messages" aria-live="polite">
              {messages.length === 0 && <li className="ws-muted">{S.ws.assistant.empty}</li>}
              {messages.map((m, i) => (
                <li key={i} className="ws-message" data-role={m.role}>
                  <span className="ws-visually-hidden">{m.role === 'user' ? S.ws.assistant.you : S.ws.assistant.ai}</span>
                  {m.content}
                </li>
              ))}
              {pending && <li className="ws-message ws-muted" data-role="assistant">{S.ws.assistant.thinking}</li>}
            </ol>
            {error !== null && <p className="ws-alert" role="alert">{S.ws.assistant.failed(error)}</p>}
            <form className="ws-composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
              <textarea className="ws-input" rows={2} value={draft} placeholder={S.ws.assistant.placeholder} aria-label={S.ws.assistant.message}
                onChange={(e) => setDraft(e.currentTarget.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
              {pending
                ? <button type="button" className="ws-button" onClick={() => abort.current?.abort()}>{S.ws.assistant.stop}</button>
                : <button type="submit" className="ws-button ws-primary" disabled={draft.trim() === ''} aria-label={S.ws.assistant.send}><Icon name="send" /></button>}
            </form>
          </>
        )}
    </aside>
  );
}

function ProviderForm({ initial, onSaved, onRemoved, onCancel }: {
  initial: ProviderSettings | null;
  onSaved: (s: ProviderSettings) => void;
  onRemoved: () => void;
  onCancel: () => void;
}): React.JSX.Element {
  const S = useStrings();
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? '');
  const [model, setModel] = useState(initial?.model ?? '');
  const [apiKey, setApiKey] = useState(initial?.apiKey ?? '');
  const [notStored, setNotStored] = useState(false);
  const valid = baseUrl.trim() !== '' && model.trim() !== '';
  return (
    <form className="ws-form ws-provider" aria-label={S.ws.assistant.providerTitle}
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        const s = { baseUrl: baseUrl.trim(), model: model.trim(), apiKey: apiKey.trim() };
        setNotStored(!saveSettings(s));
        onSaved(s);
      }}>
      <p className="ws-subtitle">{S.ws.assistant.providerTitle}</p>
      <div className="ws-presets" role="group" aria-label={S.ws.assistant.presets}>
        {PRESETS.map((p) => (
          <button key={p.id} type="button" className="ws-chip" aria-pressed={baseUrl === p.baseUrl} onClick={() => setBaseUrl(p.baseUrl)}>
            {S.ws.assistant.presetNames[p.id as PresetId]}
          </button>
        ))}
      </div>
      <label className="ws-label">{S.ws.assistant.baseUrl}
        <input className="ws-input" type="url" value={baseUrl} onChange={(e) => setBaseUrl(e.currentTarget.value)} required />
      </label>
      <label className="ws-label">{S.ws.assistant.model}
        <input className="ws-input" value={model} onChange={(e) => setModel(e.currentTarget.value)} required />
      </label>
      <label className="ws-label">{S.ws.assistant.apiKey}
        <input className="ws-input" type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.currentTarget.value)} />
      </label>
      <p className="ws-muted ws-small">{S.ws.assistant.keyNote}</p>
      {notStored && <p className="ws-alert">{S.ws.assistant.notStored}</p>}
      <div className="ws-row">
        <button type="submit" className="ws-button ws-primary" disabled={!valid}>{S.ws.assistant.save}</button>
        <button type="button" className="ws-button" onClick={onCancel}>{S.ws.cancel}</button>
        {initial !== null && <button type="button" className="ws-button ws-danger" onClick={onRemoved}>{S.ws.assistant.remove}</button>}
      </div>
    </form>
  );
}
