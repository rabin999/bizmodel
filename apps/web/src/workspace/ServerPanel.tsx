/**
 * The team server on the welcome screen: shown only when a collaboration server answers on the
 * same origin (`/api/me`). Signed out: the login form; signed in: who you are (with your role) and
 * the server's projects. Without a server nothing is shown and everything works locally.
 */
import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { serverLogin, serverLogout, serverProjects, serverUser, type ProjectUser } from './model/backend';
import { messageOf } from './model/useTarget';
import { W } from './words';

export function ServerPanel({ fetchImpl, baseUrl, onOpen }: {
  fetchImpl?: typeof fetch | undefined;
  baseUrl?: string | undefined;
  onOpen: (project: string, user: ProjectUser) => void;
}): React.JSX.Element | null {
  const [user, setUser] = useState<ProjectUser | null | undefined>(undefined);
  const [projects, setProjects] = useState<string[] | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const f = fetchImpl ?? globalThis.fetch?.bind(globalThis);

  useEffect(() => {
    if (f === undefined) return undefined;
    let alive = true;
    void serverUser(f, baseUrl).then((u) => { if (alive) setUser(u); });
    return () => { alive = false; };
  }, [f, baseUrl]);

  useEffect(() => {
    if (user === null || user === undefined || f === undefined) { setProjects(null); return; }
    serverProjects(f, baseUrl).then(setProjects).catch((e: unknown) => setError(messageOf(e)));
  }, [user, f, baseUrl]);

  if (user === undefined || f === undefined) return null;
  return (
    <section className="ws-card ws-server" aria-label={W.login.title}>
      <h2 className="ws-card-title"><Icon name="user" />{W.login.title}</h2>
      {user === null
        ? (
          <form className="ws-form" onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            serverLogin(email.trim(), password, f, baseUrl).then((u) => { setPassword(''); setUser(u); })
              .catch((x: unknown) => setError(W.login.failed(messageOf(x)))).finally(() => setBusy(false));
          }}>
            <p className="ws-muted ws-small">{W.login.text}</p>
            <label className="ws-label">{W.login.email}<input className="ws-input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.currentTarget.value)} required /></label>
            <label className="ws-label">{W.login.password}<input className="ws-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.currentTarget.value)} required /></label>
            {error !== null && <p className="ws-alert" role="alert">{error}</p>}
            <div className="ws-row"><button type="submit" className="ws-button ws-primary" disabled={busy || email.trim() === '' || password === ''}>{W.login.signIn}</button></div>
          </form>
        )
        : (
          <>
            <p className="ws-row ws-small">
              <span>{W.login.signedIn(user.name, W.login.roles[user.role] ?? user.role)}</span>
              <button type="button" className="ws-text-button" onClick={() => { void serverLogout(f, baseUrl); setUser(null); }}>{W.login.signOut}</button>
            </p>
            {error !== null && <p className="ws-alert" role="alert">{error}</p>}
            <h3 className="ws-subtitle">{W.login.projects}</h3>
            {projects === null ? <p className="ws-loading" role="status">…</p> : projects.length === 0 ? <p className="ws-muted">{W.login.noProjects}</p> : (
              <ul className="ws-example-list">
                {projects.map((p) => (
                  <li key={p}>
                    <button type="button" className="ws-row-button" onClick={() => onOpen(p, user)}>
                      <Icon name="module" /><span className="ws-ellipsis">{p}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
    </section>
  );
}
