/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useState } from 'react';
import { Button } from '../../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../ui/card';
import { HOSTED_OTARI_ADDRESS, HOSTED_OTARI_EU_ADDRESS } from '../../../skink/otari/otariAddress';

export default function OtariSearch() {
  const api = window.electron.otari;
  const [address, setAddress] = useState(HOSTED_OTARI_ADDRESS);
  const [chatServer, setChatServer] = useState('');
  const reuse = !!chatServer && address.trim() === chatServer;
  const [saved, setSaved] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    Promise.all([api.searchServers(), api.chatServers()]).then(([servers, chats]) => {
      setSaved(servers);
      if (chats.length) {
        setChatServer(chats[0]);
        setAddress(chats[0]);
      }
    }).catch(() => setError('Could not load web search settings.'));
    return () => { void api.cancelConnect(); };
  }, []);

  async function change() {
    setBusy(true);
    setError('');
    try {
      if (saved?.length) {
        const result = await api.disconnect(saved[0]);
        if (result === 'failed') setError('Otari could not revoke the key. Try again when the server is available.');
        if (result === 'locked') setError('Unlock credential storage and try again.');
        if (result === 'unrevoked') setError("Otari is disconnected, but its key couldn't be revoked. You can revoke it in Otari.");
      } else {
        const result = reuse ? await api.useChatForSearch(chatServer) : await api.connectSearch(address.trim());
        if (result === 'connected') setChatServer('');
        if (result === 'failed') setError('Could not sign in. Check the Otari server address and try again.');
        if (result === 'locked') setError('The key could not be saved. Unlock credential storage and reconnect.');
      }
      setSaved(await api.searchServers());
    } catch {
      setError('Could not update web search settings.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="rounded-lg">
      <CardHeader className="pb-0">
        <CardTitle className="mb-1">Web search</CardTitle>
        <CardDescription>
          {saved?.length ? 'Searches use ' + saved[0] + '. Disconnecting also ends any chat connection using this sign-in.' :
            'Searches use Keenable until you choose Otari for search. Chat requires separate confirmation.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-end gap-3 pt-4 px-4">
        {saved?.length === 0 && (
          <label className="flex flex-1 flex-col gap-1 text-sm">
            Otari server
            <input id="otari-search-address" type="url" value={address} disabled={busy}
              className="rounded-lg border border-border-default bg-transparent px-3 py-2"
              onChange={event => setAddress(event.target.value)} />
            <span className="text-text-muted">EU accounts: use {HOSTED_OTARI_EU_ADDRESS}</span>
          </label>
        )}
        <Button disabled={busy || !saved || (!saved.length && !address.trim())} onClick={change}>
          {saved?.length ? 'Disconnect Otari' : busy ? 'Signing in…' : reuse ? 'Use chat sign-in for search' : 'Sign in to Otari'}
        </Button>
        {busy && !saved?.length && <Button onClick={() => api.cancelConnect()}>Cancel</Button>}
        {error && <p className="w-full text-sm" role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
