/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useState } from 'react';
import { Cloud, Laptop, Globe } from 'lucide-react';
import { HOSTED_OTARI_ADDRESS, HOSTED_OTARI_EU_ADDRESS } from '../../skink/otari/otariAddress';
import { Button } from '../ui/button';

const mac = window.electron.platform === 'darwin';
const choices = [
  {
    id: 'local',
    icon: Laptop,
    title: 'Local',
    description: `Run Nemotron 3.5 on your ${mac ? 'Mac' : 'device'}. Messages and page content stay here for inference. Needs 16 GB of memory or more.`,
    action: 'Download Nemotron · 5.1 GB',
  },
  {
    id: 'chatgpt',
    icon: Cloud,
    title: 'ChatGPT',
    description: `Sign in through your browser to use your ChatGPT plan. OpenAI receives messages, tool definitions and any page content the agent reads. Saved memories stay on your ${mac ? 'Mac' : 'device'}.`,
    action: 'Continue with ChatGPT',
  },
];

export default function ProviderSelector() {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [hasOtari, setHasOtari] = useState<boolean | null>(null);
  const [address, setAddress] = useState(HOSTED_OTARI_ADDRESS);
  const [chatServers, setChatServers] = useState<string[]>([]);
  // Otari refused the saved key: offer sign-in beside it, for the same server.
  const [signInAgain, setSignInAgain] = useState(false);
  const otariButton = useRef<HTMLButtonElement>(null);
  const api = window.electron.otari;

  async function refreshOtari() {
    const [available, servers] = await Promise.all([window.electron.hasOtari(), api.chatServers()]);
    setHasOtari(available);
    setChatServers(servers);
  }
  const [accounts, setAccounts] = useState<{id:string; label:string; active:boolean; connected:boolean}[]>([]);
  const [account, setAccount] = useState('');
  const selected = accounts.find(a => a.id === account);
  async function signOut() {
    setBusy('signout');
    setError('');
    try {
      const revoked = await window.electron.signOutChatGPT(account);
      setAccounts(await window.electron.chatGPTAccounts());
      if (!revoked) setError('Signed out locally. Check ChatGPT Settings to disconnect Skink.');
    } catch {
      setError('Could not sign out of ChatGPT.');
    } finally {
      setBusy('');
    }
  }

  function showProblem(problem: string | {error?: string; signInAgain?: string}) {
    if (typeof problem === 'string') return setError(problem);
    setError(problem.error || '');
    if (!problem.signInAgain) return;
    setAddress(problem.signInAgain);
    setSignInAgain(true);
  }

  const [cached, setCached] = useState(false);
  const [progress, setProgress] = useState('');
  useEffect(() => {
    window.electron.chatGPTAccounts().then(list => {
      setAccounts(list);
      setAccount(list.find(a => a.active)?.id || list[0]?.id || '');
    }).catch(() => setError('Could not load ChatGPT accounts. Unlock credential storage and try again.'));
    refreshOtari().catch(() => setError('Could not load Otari sign-ins.'));
    window.electron.modelCached().then(setCached).catch(() => {});

    window.electron.setupError().then(showProblem).catch(() => {});
    return window.electron.on('modelProgress', ([text]) => setProgress(text));
  }, []);

  async function updateSignIn(disconnect?: string) {
    setBusy(disconnect ? 'disconnect' : 'signin');
    setError('');
    try {
      if (disconnect) {
        const result = await api.disconnect(disconnect);
        if (result === 'failed') setError('Could not disconnect Otari. Try again later.');
        else if (result === 'locked') setError('Unlock credential storage and try again.');
        else {
          if (result === 'unrevoked') setError("Otari is disconnected, but its key couldn't be revoked. You can revoke it in Otari.");
          setSignInAgain(false);
          setAddress(HOSTED_OTARI_ADDRESS);
        }
      } else {
        const result = await api.connectChat(address.trim());
        if (result === 'failed') setError('Could not sign in. Check the Otari server address and try again.');
        if (result === 'locked') setError('Unlock credential storage and try again.');
        if (result === 'connected') setSignInAgain(false);
      }
      await refreshOtari();
    } catch {
      setError('Could not update your Otari sign-in.');
    } finally {
      setBusy('');
      requestAnimationFrame(() => otariButton.current?.focus());
    }
  }

  async function choose(id: string) {
    setBusy(id);
    setProgress('');
    setError('');
    try {
      const result = await window.electron.chooseProvider(id, id === 'chatgpt' ? account : undefined);
      if (result === true) return;
      if (result?.damaged) setCached(false);
      if (result?.error) showProblem(result);
    } catch {
      setError('Could not switch providers. Please try again.');
    }
    setBusy('');
    if (id === 'otari') requestAnimationFrame(() => otariButton.current?.focus());
  }

  return (
    <>
      {error && <p role="alert" className="mb-4 text-sm">{error}</p>}
      <div style={{display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 270px), 1fr))', gap: 16}}>
        <section className="flex min-w-0 flex-col gap-3 border border-border-default rounded-xl p-6">
          <Globe size={24} aria-hidden />
          <h2 className="text-lg font-medium">Otari</h2>
          <p className="text-sm text-text-muted flex-1" id="otari-info">
            {signInAgain ? 'Your saved sign-in wasn’t accepted.' : chatServers.length ? 'Signed in to Otari. Your web search settings are unchanged.' :
              hasOtari ? 'Web search sign-in doesn’t switch your chat provider.' :
              'Sign in without a download. Web search stays the same.'}
            {' '}Confirm the server before Skink requests models or sends messages, tool definitions or page content.
          </p>
          <div className="flex flex-col gap-3">
            {(hasOtari === false || signInAgain) && (
              <label className="flex flex-1 flex-col gap-1 text-sm">
                Otari server
                <input id="otari-chat-address" type="url" value={address} disabled={!!busy}
                  className="min-w-0 rounded-lg border border-border-default bg-transparent px-3 py-2"
                  onChange={event => setAddress(event.target.value)} />
                <span className="text-text-muted">EU accounts: use {HOSTED_OTARI_EU_ADDRESS}</span>
              </label>
            )}
            <Button ref={otariButton} disabled={!!busy || hasOtari === null || (!hasOtari && !address.trim())}
              aria-describedby="otari-info" onClick={() => hasOtari ? choose('otari') : updateSignIn()}>
              {busy === 'signin' ? 'Signing in…' : busy === 'otari' ? 'Connecting…' :
                hasOtari ? 'Use saved Otari' : 'Sign in to Otari'}
            </Button>
            {hasOtari && signInAgain && (
              <Button variant="outline" disabled={!!busy || !address.trim()} onClick={() => updateSignIn()}>
                Sign in to Otari again
              </Button>
            )}
            {busy === 'signin' && <Button onClick={() => api.cancelConnect()}>Cancel</Button>}
            {chatServers.map(server => (
              <Button key={server} variant="ghost" disabled={!!busy} className="h-auto whitespace-normal break-all" onClick={() => updateSignIn(server)}>
                Disconnect {server}
              </Button>
            ))}
          </div>
        </section>
        {choices.map(({id, title, icon: Icon, description, action}) => (
          <section key={id} className="flex flex-col gap-3 border border-border-default rounded-xl p-6">
            <Icon size={24} aria-hidden />
            <h2 className="text-lg font-medium">{title}</h2>
            <p className="text-sm text-text-muted flex-1 mb-3">{description}</p>
            {id === 'chatgpt' && accounts.length > 0 && (
              <select aria-label="ChatGPT account" value={account} disabled={!!busy}
                className="min-w-0 rounded-lg border border-border-default bg-transparent px-2 py-2"
                onChange={event => setAccount(event.target.value)}>
                {accounts.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
                <option value="">Add another account</option>
              </select>
            )}
            <Button disabled={!!busy} onClick={() => choose(id)}>
              {busy === id ? progress || 'Opening…' : id === 'local' && cached ? 'Use Nemotron' : action}
            </Button>
            {id === 'chatgpt' && busy === 'chatgpt' && (
              <Button variant="ghost" onClick={() => window.electron.cancelChatGPT()}>Cancel</Button>
            )}
            {id === 'chatgpt' && selected?.connected && (
              <Button variant="ghost" disabled={!!busy} onClick={signOut}>Sign out of ChatGPT</Button>
            )}
            {busy === 'local' && id === 'local' && (
              <Button variant="ghost" onClick={() => window.electron.cancelModel()}>Cancel</Button>
            )}
          </section>
        ))}
      </div>
      <p className="text-sm text-text-muted mt-4">Switch models in a chat. Skink asks before sharing earlier messages with another provider.</p>
    </>
  );
}
