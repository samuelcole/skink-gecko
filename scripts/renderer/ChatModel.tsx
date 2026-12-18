/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

type ModelEntry = { label: string; choice: string; selected: boolean };
type ChatOptions = { unavailable?: boolean; current: string; models: ModelEntry[]; providers: ModelEntry[] };

function ChatModel({ sessionId, disabled, dropdownRef }: ModelsBottomBarProps) {
  const [current, setCurrent] = useState('');
  const [options, setOptions] = useState<ChatOptions>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const generation = useRef(0);
  const nextProvider = useRef<string>();

  useEffect(() => {
    const id = ++generation.current;
    setCurrent('');
    window.electron.chatModel(sessionId).then(label => {
      if (generation.current === id) setCurrent(label);
    }).catch(() => setError('Could not read the current model.'));
    const unsubscribe = window.electron.on('chat.route', ([session, label]) => {
      if (session === sessionId) {
        setCurrent(label);
        setError('The switch didn’t finish. Your previous model is selected.');
      }
    });
    return () => { generation.current++; unsubscribe(); };
  }, [sessionId]);

  async function load(provider?: string) {
    const id = ++generation.current;
    setOptions(undefined);
    setError('');
    try {
      const list = await window.electron.chatModels(sessionId, provider);
      if (generation.current !== id) return;
      setOptions(list);
      if (list.unavailable) setError("Models unavailable. Check your sign-in or choose another provider.");
      if (provider) setOpen(true);
      setCurrent(list.current);
    } catch {
      if (generation.current === id) setError('Could not load models. Check your sign-in and try again.');
    }
  }

  async function select(choice: string) {
    setBusy(true);
    setError('');
    try {
      const label = await window.electron.selectChatModel(sessionId, choice);
      if (label) setCurrent(label);
    } catch {
      setError('Could not switch models. Your previous selection is unchanged.');
    } finally {
      setBusy(false);
    }
  }

  return <div ref={dropdownRef} className="relative flex min-w-0 items-center">
    <DropdownMenu open={open} onOpenChange={value => {
      setOpen(value);
      if (value) void load();
      else generation.current++;
    }}>
      <DropdownMenuTrigger disabled={disabled || busy} title={current}
        aria-label={'Current model, ' + current}
        className="flex min-w-0 max-w-[280px] items-center text-xs text-text-primary/70 hover:text-text-primary disabled:opacity-50">
        <Bot className="mr-1 h-4 w-4 flex-shrink-0" />
        <span className="truncate">{current || 'Choose model'}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-72 max-h-80 overflow-y-auto text-sm"
        onCloseAutoFocus={() => {
          const provider = nextProvider.current;
          nextProvider.current = undefined;
          if (provider) void load(provider);
        }}>
        <div className="px-2 py-1 text-xs text-text-muted">For the next message</div>
        {!options && !error && <div role="status" className="p-2">Loading models…</div>}
        {options?.models.map(item => <DropdownMenuItem key={item.choice}
          disabled={disabled || busy || item.selected} onSelect={() => void select(item.choice)}>
          <span className="truncate">{item.label}</span>
          {item.selected && <span className="ml-auto">✓</span>}
        </DropdownMenuItem>)}
        {!!options?.providers.length && <DropdownMenuSeparator />}
        {options?.providers.map(item => <DropdownMenuItem key={item.choice}
          disabled={disabled || busy} onSelect={() => { nextProvider.current = item.choice; }}>{item.label}</DropdownMenuItem>)}
        {error && <div role="alert" className="p-2">{error}</div>}
      </DropdownMenuContent>
    </DropdownMenu>
    {!open && error && <span role="alert" className="text-xs">{error}</span>}
  </div>;
}
