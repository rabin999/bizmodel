/**
 * The right-hand assistant (EXT-01, EXT-14): the business agent of `@bizmodel/agent`, in the
 * browser, over the revision on screen. It changes the model only through the command layer (the
 * same commands as the Build editors), shows each change set as a card, asks when requirements are
 * incomplete (with options), cites model objects with how firm each fact is (approved, draft,
 * assumption, unresolved) as chips that open the object, and gets the person's confirmation
 * through the explanation dialog before staged changes are applied to a draft.
 *
 * Any OpenAI-compatible provider works (a local Ollama or LM Studio included; no paid service is
 * needed). Without one it says so, and a question still gets what the model itself says.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AgentSession,
  OpenAICompatibleProvider,
  type AgentWorkspace,
  type ChangeSet,
  type ChatProvider,
  type Explanation,
  type Selection,
  type TurnResult,
} from '@bizmodel/agent';
import { useStrings } from '../../i18n';
import { Icon } from '../Icon';
import { W } from '../words';
import { clearSettings, isConfigured, loadSettings, PRESETS, saveSettings, type PresetId, type ProviderSettings } from './provider';

export interface AssistantContext {
  /** Passed to the agent as the selection (module / process ids of the model). */
  readonly selection: Selection;
  /** What the person is looking at, in words, and its id (for objects that are not a module or process). */
  readonly label: string | null;
  readonly objectId: string | null;
}

type Entry =
  | { readonly kind: 'user'; readonly text: string }
  | { readonly kind: 'turn'; readonly turn: TurnResult; readonly offline: boolean }
  | { readonly kind: 'note'; readonly text: string };

interface Props {
  readonly ws: AgentWorkspace | null;
  /** The revision in words, for the note when it changes. */
  readonly targetLabel: string;
  readonly context: AssistantContext;
  readonly onClose: () => void;
  /** The workspace changed (a command ran, a draft was opened, changes were applied). */
  readonly onChanged: () => void;
  /** Shows the explanation and resolves with the person's decision. */
  readonly confirm: (e: Explanation) => Promise<boolean>;
  /** A cited object was clicked. */
  readonly onNavigate: (id: string) => void;
  readonly fetchImpl?: typeof fetch | undefined;
  /** Injected in tests: a scripted provider (`FakeProvider`) instead of the configured one. */
  readonly provider?: ChatProvider | null | undefined;
}

export function AssistantPanel({ ws, targetLabel, context, onClose, onChanged, confirm, onNavigate, fetchImpl, provider: injected }: Props): React.JSX.Element {
  const S = useStrings();
  const [settings, setSettings] = useState<ProviderSettings | null>(() => loadSettings());
  const [editing, setEditing] = useState(false);
  const [entries, setEntries] = useState<readonly Entry[]>([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [sendContext, setSendContext] = useState(true);
  const abort = useRef<AbortController | null>(null);
  const contextRef = useRef(context);
  contextRef.current = context;
  const confirmRef = useRef(confirm);
  confirmRef.current = confirm;
  const listRef = useRef<HTMLOListElement>(null);

  const provider = useMemo((): ChatProvider | null => {
    if (injected !== undefined) return injected;
    if (!isConfigured(settings)) return null;
    try {
      return new OpenAICompatibleProvider(settings, fetchImpl === undefined ? {} : { fetch: fetchImpl });
    } catch {
      return null;
    }
  }, [injected, settings, fetchImpl]);

  // One session per workspace and provider: the conversation continues while the same revision is
  // open (a draft the agent opens is the same workspace).
  const session = useMemo(() => {
    if (ws === null) return null;
    return new AgentSession(ws, provider, {
      mode: provider === null ? 'ask' : 'build',
      get selection() { return sendContextRef.current ? contextRef.current.selection : {}; },
      confirm: (e) => confirmRef.current(e),
      get signal() { return abort.current?.signal; },
      onEvent: (e) => {
        if (e.type === 'round') setPending(W.assistant.working(e.round));
        if (e.type === 'tool') setPending((p) => `${p?.split(' · ')[0] ?? ''} · ${W.assistant.tool(e.name)}`);
      },
    } as ConstructorParameters<typeof AgentSession>[2]);
  }, [ws, provider]);
  const sendContextRef = useRef(sendContext);
  sendContextRef.current = sendContext;

  // A new revision on screen: say so in the conversation.
  const lastTarget = useRef(targetLabel);
  useEffect(() => {
    if (lastTarget.current !== targetLabel && entries.length > 0) setEntries((all) => [...all, { kind: 'note', text: W.assistant.switched(targetLabel) }]);
    lastTarget.current = targetLabel;
  }, [targetLabel]);

  useEffect(() => {
    const el = listRef.current;
    if (el !== null && typeof el.scrollTo === 'function') el.scrollTo({ top: el.scrollHeight });
  }, [entries, pending]);

  async function send(textIn?: string): Promise<void> {
    const text = (textIn ?? draft).trim();
    if (text === '' || session === null || pending !== null) return;
    const ctx = contextRef.current;
    const extra = sendContext && ctx.objectId !== null && ctx.label !== null ? `\n${W.assistant.lookingAt(`${ctx.label} [${ctx.objectId}]`)}` : '';
    setEntries((all) => [...all, { kind: 'user', text }]);
    if (textIn === undefined) setDraft('');
    setPending(W.assistant.working(1));
    abort.current = new AbortController();
    try {
      const turn = await session.send(`${text}${extra}`);
      setEntries((all) => [...all, { kind: 'turn', turn, offline: session.provider === null }]);
    } catch (e) {
      setEntries((all) => [...all, { kind: 'note', text: W.assistant.providerError(e instanceof Error ? e.message : String(e)) }]);
    } finally {
      setPending(null);
      abort.current = null;
      onChanged();
    }
  }

  const configured = provider !== null;
  return (
    <aside className="ws-assistant" aria-label={S.ws.assistant.title}>
      <header className="ws-panel-head">
        <span className="ws-panel-title"><Icon name="chat" />{S.ws.assistant.title}</span>
        <span className="ws-panel-actions">
          {entries.length > 0 && (
            <button type="button" className="ws-icon-button" aria-label={W.assistant.newConversation} title={W.assistant.newConversation}
              disabled={pending !== null} onClick={() => { setEntries([]); session?.messages.splice(0); }}><Icon name="new" /></button>
          )}
          <button type="button" className="ws-icon-button" aria-label={S.ws.assistant.settings} title={S.ws.assistant.settings}
            aria-pressed={editing} onClick={() => setEditing((v) => !v)}><Icon name="settings" /></button>
          <button type="button" className="ws-icon-button" aria-label={S.ws.assistant.hide} title={S.ws.assistant.hide} onClick={onClose}><Icon name="close" /></button>
        </span>
      </header>

      {editing
        ? <ProviderForm initial={settings} onSaved={(s) => { setSettings(s); setEditing(false); }}
            onRemoved={() => { clearSettings(); setSettings(null); setEditing(false); }} onCancel={() => setEditing(false)} />
        : (
          <>
            {configured
              ? <p className="ws-muted ws-small ws-assistant-meta">{provider.label} · {W.assistant.label}</p>
              : (
                <div className="ws-note ws-assistant-noprovider" role="status">
                  <p className="ws-empty-title">{S.ws.assistant.noProviderTitle}</p>
                  <p className="ws-small">{W.assistant.noProvider}</p>
                  <button type="button" className="ws-button" onClick={() => setEditing(true)}>{S.ws.assistant.setUp}</button>
                </div>
              )}
            <ol className="ws-messages" ref={listRef} aria-live="polite" aria-busy={pending !== null}>
              {entries.length === 0 && (
                <li className="ws-assistant-empty">
                  <p className="ws-muted">{W.assistant.empty}</p>
                  <p className="ws-muted ws-small">{W.assistant.emptyHint}</p>
                </li>
              )}
              {entries.map((e, i) => (
                <li key={i} className="ws-entry" data-kind={e.kind}>
                  {e.kind === 'user' && <p className="ws-message" data-role="user"><span className="ws-visually-hidden">{S.ws.assistant.you}</span>{e.text}</p>}
                  {e.kind === 'note' && <p className="ws-muted ws-small ws-entry-note">{e.text}</p>}
                  {e.kind === 'turn' && <Turn turn={e.turn} offline={e.offline} busy={pending !== null} onOption={(o) => void send(o)} onNavigate={onNavigate} />}
                </li>
              ))}
              {pending !== null && <li className="ws-message ws-muted" data-role="assistant" role="status">{pending}</li>}
            </ol>
            <form className="ws-composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
              {context.label !== null && (
                <span className="ws-context-chip" data-off={sendContext ? undefined : 'true'}>
                  <span className="ws-ellipsis">{W.assistant.context(context.label)}</span>
                  <button type="button" className="ws-chip-x" aria-pressed={!sendContext} aria-label={W.assistant.clearContext} title={W.assistant.clearContext}
                    onClick={() => setSendContext((v) => !v)}><Icon name="close" size={12} /></button>
                </span>
              )}
              <div className="ws-composer-row">
                <textarea className="ws-input" rows={2} value={draft} placeholder={W.assistant.placeholder} aria-label={S.ws.assistant.message}
                  disabled={ws === null}
                  onChange={(e) => setDraft(e.currentTarget.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
                {pending !== null
                  ? <button type="button" className="ws-button" onClick={() => abort.current?.abort()}>{S.ws.assistant.stop}</button>
                  : <button type="submit" className="ws-button ws-primary" disabled={draft.trim() === '' || ws === null} aria-label={S.ws.assistant.send} title={S.ws.assistant.send}><Icon name="send" /></button>}
              </div>
            </form>
          </>
        )}
    </aside>
  );
}

function Turn({ turn, offline, busy, onOption, onNavigate }: {
  turn: TurnResult; offline: boolean; busy: boolean; onOption: (o: string) => void; onNavigate: (id: string) => void;
}): React.JSX.Element {
  const S = useStrings();
  const text = turn.kind === 'no-provider' && offline ? turn.text.split('\n\n').slice(1).join('\n\n') : turn.text;
  return (
    <div className="ws-turn" data-kind={turn.kind}>
      {turn.changes.length > 0 && (
        <ul className="ws-change-cards" aria-label={W.assistant.changeSet}>
          {turn.changes.slice(0, 3).map((c, i) => <ChangeCard key={i} change={c} />)}
          {turn.changes.length > 3 && (
            <li>
              <details className="ws-details">
                <summary>{W.assistant.moreChanges(turn.changes.length - 3)}</summary>
                <ul className="ws-change-cards">{turn.changes.slice(3).map((c, i) => <ChangeCard key={i} change={c} />)}</ul>
              </details>
            </li>
          )}
        </ul>
      )}
      {turn.toolErrors.length > 0 && (
        <ul className="ws-plain-list ws-tool-errors">
          {turn.toolErrors.map((t, i) => (
            <li key={i} className="ws-tool-error"><Icon name="alert" /><span><strong>{W.assistant.toolError(t.name, t.error?.code ?? '')}</strong> {t.error?.message}</span></li>
          ))}
        </ul>
      )}
      {turn.kind === 'error' && <p className="ws-alert" role="alert">{W.assistant.providerError(turn.text)}</p>}
      {turn.kind === 'limit' && <p className="ws-note">{W.assistant.limit}</p>}
      {turn.kind === 'no-provider' && offline && <p className="ws-muted ws-small">{W.assistant.asking}</p>}
      {turn.kind !== 'error' && turn.kind !== 'limit' && text.trim() !== '' && (
        <p className="ws-message" data-role="assistant"><span className="ws-visually-hidden">{S.ws.assistant.ai}</span>{text}</p>
      )}
      {turn.question !== undefined && (
        <div className="ws-question" role="group" aria-label={W.assistant.question}>
          {turn.question.question.trim() !== text.trim() && <p className="ws-question-text"><Icon name="question" />{turn.question.question}</p>}
          {turn.question.missing.length > 0 && (
            <p className="ws-muted ws-small">{W.assistant.missing}: {turn.question.missing.join(' · ')}</p>
          )}
          {turn.question.options.length > 0 && (
            <div className="ws-options">
              {turn.question.options.map((o) => <button key={o} type="button" className="ws-chip ws-option" disabled={busy} onClick={() => onOption(o)}>{o}</button>)}
            </div>
          )}
        </div>
      )}
      {turn.citations.length > 0 && (
        <div className="ws-citations" aria-label={W.assistant.sources}>
          <span className="ws-muted ws-small">{W.assistant.sources}</span>
          {turn.citations.map((c) => (
            <button key={c.id} type="button" className="ws-citation" data-label={c.label} title={c.id} onClick={() => onNavigate(c.id)}>
              <span className="ws-ellipsis">{c.name}</span>
              <span className="ws-citation-label">{W.assistant.labels[c.label] ?? c.label}</span>
            </button>
          ))}
        </div>
      )}
      {turn.unknownIds.length > 0 && <p className="ws-muted ws-small">{W.assistant.notInModel}: {turn.unknownIds.join(', ')}</p>}
    </div>
  );
}

function ChangeCard({ change }: { change: ChangeSet }): React.JSX.Element {
  const state = change.files.length === 0 ? 'none' : change.staged ? 'staged' : 'applied';
  const check = (change.details as { check?: { passed: boolean; mismatches: readonly string[] } } | undefined)?.check;
  const introduced = change.validation.introduced;
  return (
    <li className="ws-change-card" data-state={state}>
      <div className="ws-change-head">
        <span className="ws-tag" data-state={state}>{state === 'none' ? W.assistant.noChangeTag : state === 'staged' ? W.assistant.stagedTag : W.assistant.appliedTag}</span>
        <code className="ws-id">{change.command}</code>
      </div>
      <p className="ws-change-summary">{change.summary}</p>
      {check !== undefined && (
        <p className="ws-small" data-passed={String(check.passed)}>{check.passed ? W.assistant.checkPassed : `${W.assistant.checkFailed}: ${check.mismatches.join('; ')}`}</p>
      )}
      {introduced.length > 0 && (
        <details className="ws-details">
          <summary className="ws-small">{W.assistant.newIssues(introduced.length)}</summary>
          <ul className="ws-plain-list ws-small">{introduced.map((i, n) => <li key={n}><code className="ws-id">{i.code}</code> {i.message}</li>)}</ul>
        </details>
      )}
    </li>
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
