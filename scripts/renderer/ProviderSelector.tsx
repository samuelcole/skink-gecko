/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useState } from 'react';
import { Cloud, Laptop } from 'lucide-react';
import { Button } from '../ui/button';

const choices = [
  {
    id: 'local',
    icon: Laptop,
    title: 'On this Mac',
    description: 'Run Nemotron 3.5 on your Mac. Messages and page content stay here for inference. Recommended for Macs with 16 GB of memory or more.',
    action: 'Download Nemotron · 5.1 GB',
  },
  {
    id: 'codex',
    icon: Cloud,
    title: 'Codex',
    description: 'Use the Codex CLI with your ChatGPT sign-in. Messages, tool definitions and any page content the agent reads go to OpenAI. Saved memories are not supplied to Codex.',
    action: 'Use Codex',
  },
];

export default function ProviderSelector() {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [hasOtari, setHasOtari] = useState(false);
  const [cached, setCached] = useState(false);
  const [progress, setProgress] = useState('');
  useEffect(() => {
    window.electron.hasOtari().then(setHasOtari).catch(() => {});
    window.electron.modelCached().then(setCached).catch(() => {});

    window.electron.setupError().then(setError).catch(() => {});
    return window.electron.on('modelProgress', ([text]) => setProgress(text));
  }, []);

  async function choose(id: string) {
    setBusy(id);
    setProgress('');
    setError('');
    try {
      const result = await window.electron.chooseProvider(id);
      if (result === true) return;
      if (result?.damaged) setCached(false);
      if (result?.error) setError(result.error);
    } catch {
      setError('Could not switch providers. Please try again.');
    }
    setBusy('');
  }

  return (
    <>
      {error && <p role="alert" className="mb-4 text-sm">{error}</p>}
      <div style={{display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: 16}}>
        {choices.map(({id, title, icon: Icon, description, action}) => (
          <section key={id} className="flex flex-col gap-3 border border-border-default rounded-xl p-6">
            <Icon size={24} aria-hidden />
            <h2 className="text-lg font-medium">{title}</h2>
            <p className="text-sm text-text-muted flex-1 mb-3">{description}</p>
            <Button disabled={!!busy} onClick={() => choose(id)}>
              {busy === id ? progress || 'Opening…' : id === 'local' && cached ? 'Use Nemotron' : action}
            </Button>
            {busy === 'local' && id === 'local' && (
              <Button variant="ghost" onClick={() => window.electron.cancelModel()}>Cancel</Button>
            )}
          </section>
        ))}
      </div>
      {hasOtari && (
        <div className="mt-4">
          <p className="text-sm text-text-muted mb-2">
            Web search sign-in doesn’t switch your chat provider. Confirm the Otari server before using it for chat.
          </p>
          <Button disabled={!!busy} onClick={() => choose('otari')}>
            {busy === 'otari' ? 'Connecting…' : 'Use saved Otari'}
          </Button>
        </div>
      )}
      <p className="text-sm text-text-muted mt-4">You can switch later. Each provider and server has its own chat history.</p>
    </>
  );
}
