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
    description: 'Run a local GGUF model. Your messages and page content stay on this Mac during inference.',
    action: 'Choose a GGUF file…',
  },
  {
    id: 'codex',
    icon: Cloud,
    title: 'Codex',
    description: 'Use the Codex CLI with your ChatGPT sign-in. Messages, tool definitions and any page content the agent reads go to OpenAI.',
    action: 'Use Codex',
  },
];

export default function ProviderSelector() {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    window.electron.setupError().then(setError).catch(() => {});
  }, []);

  async function choose(id: string) {
    setBusy(id);
    try {
      if (await window.electron.chooseProvider(id)) return;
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
              {busy === id ? 'Opening…' : action}
            </Button>
          </section>
        ))}
      </div>
      <p className="text-sm text-text-muted mt-4">You can switch later. Local and Codex chats have separate histories.</p>
    </>
  );
}
