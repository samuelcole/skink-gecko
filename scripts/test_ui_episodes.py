"""Headless checks for the page → window → agent site-learning boundary.

The scripted endpoint records only the episode, never the agent's connection
headers. It checks every request for the synthetic input, including non-episode
requests. The actor tap checks the data before the parent can redact it.
"""
import json
import os
import re
import sys
from unittest import mock
import time
import unittest
from pathlib import Path

from test_ui_next import SCRIPTED_AGENT, executable, take_option
from test_ui_searches import UISearches, SITES, Shops


AGENT = SCRIPTED_AGENT.replace('    method = m.get("method")', '''
    if ('quill' + 'feather') in line.lower():
        open(data + "/leak", "w").close()
    method = m.get("method")
    if method == "_skink/memory":
        if os.path.exists(data + '/offline'):
            out(id=m['id'], error={'code': -32603, 'message': 'offline'})
        elif os.path.exists(data + '/pending'):
            def ready(request):
                while os.path.exists(data + '/pending'): time.sleep(.05)
                out(id=request, result={})
            threading.Thread(target=ready, args=(m['id'],), daemon=True).start()
        else:
            out(id=m["id"], result={})
        continue
    if method == "skink/site-episode":
        if m['params']['action'] == 'start':
            out(id=m['id'], result={'generation': ''})
            continue
        with open(data + "/episodes", "a") as f: print(json.dumps(m["params"]), file=f)
        out(id=m["id"], result={})
        continue''')


class Episodes(UISearches):
    def public_shop(self, m):
        # The fixture uses a reserved suffix. Treat just the bookshop as a
        # public site; keep the real local-address checks for everything else.
        m.execute_script('''Cc['@mozilla.org/security/certoverride;1'].getService(Ci.nsICertOverrideService)
            .setDisableAllSecurityChecksAndLetAttackersInterceptMyData(true);
            const {SkinkAgent} = ChromeUtils.importESModule('resource:///actors/SkinkAgent.sys.mjs');
            const local = SkinkAgent.localAddresses, original = local.onlyLocal.bind(local);
            local.onlyLocal = uri => uri.asciiHost === 'books.example' ? false : original(uri);
            const resolves = local.resolvesHere.bind(local);
            local.resolvesHere = async channel => channel.URI.host === 'books.example' ? false : resolves(channel);''')

    def shop(self, memory='installed', enabled=True, start='/', framed=False, restored=False):
        form = '''<button id=next onclick="this.textContent='Advanced'">Next</button>
          <form autocomplete=off onsubmit="event.preventDefault(); document.title='Submitted'">
            <label>Password <input type=password id=secret name=p></label><button id=login>Sign in</button>
          </form><form autocomplete=off onsubmit="event.preventDefault(); document.title='Results'">
          <label>Search <input id=box name=q type=search></label><button id=go>Search</button>
          </form><script>history.replaceState(null, '', '/books.html?q=old#ignored')</script>'''
        if framed:
            form = '''<iframe id=frame srcdoc='<form><label>Search <input id=box type=search></label>
                <button id=go>Search</button></form>'></iframe>'''
        self.enterContext(mock.patch.dict(SITES, books=(form, None)))
        self.origin = 'https://books.example'
        self.words = 'quillfeather'
        files = {memory: True}
        if restored:
            files['items.json'] = [dict(identifier='saved', sessionId='s1', text='Bookshop',
                created_at='', updated_at='', state='open', status='idle', result='Opened', page=self.origin + start)]
        m = self.run_app(True, agent=AGENT, memory='stand-in', files=files, extra_prefs={
            **self.shop_prefs(), 'skink.ui.siteEpisodes': enabled, 'skink.ui.siteGuides': True,
            'skink.ui.siteLearning': True,
            'skink.test.episodeIdleMs': 300,
        })
        self.public_shop(m)
        self.wait_agent_ready(m)
        self.wait_memory(m, {'offline': 'start', 'pending': 'checking'}.get(memory, 'installed'))
        if restored:
            self.wait(lambda: len(self.rows(m)) == 1, 'the saved task')
            self.real_click(m, '[data-testid=item] [data-testid=item-open]')
        else:
            self.ask_scripted_calls(m, [['webpane_open', {'url': self.origin + start}]], same_task=False)
        self.wait(lambda: self.title(m) == ('front' if start == '/' else 'answer'), 'the bookshop')
        m.execute_script('''
          const global = window.skinkPaneHost.selected().browsingContext.currentWindowGlobal;
          window.messages = [];
          for (const name of ['SkinkPage', 'SkinkSearch']) {
            const actor = global.getActor(name), receive = actor.receiveMessage;
            actor.receiveMessage = function(message) {
              window.messages.push([message.name, JSON.stringify(message.data)]);
              return receive.call(this, message);
            };
          }
        ''')
        return m

    def episodes(self):
        file = self.data_root / 'episodes'
        return [json.loads(line) for line in file.read_text().splitlines()] if file.exists() else []

    @unittest.skipUnless(os.environ.get('SKINK_SCRIPTED_AGENT'), 'needs the agent’s memory-agent fixture and the site-learning host')
    def test_learn_and_repeat(self):
        """Real learner, scripted provider. One hand run, then one AI run, not two workflows."""
        form = '''<form autocomplete=off onsubmit="event.preventDefault(); document.title='Results'">
            <label>Search <input id=box name=q type=search></label><button id=go>Search</button></form>'''
        self.enterContext(mock.patch.dict(SITES, books=(form, None)))
        m = self.run_app(True, scripted_model=True, memory='stand-in', extra_prefs={
            **self.shop_prefs(), 'skink.ui.siteEpisodes': True, 'skink.ui.siteGuides': True,
            'skink.ui.siteLearning': True, 'skink.test.episodeIdleMs': 300,
        })
        self.public_shop(m)
        self.wait_agent_ready(m)
        self.wait_memory(m, 'installed')
        url = 'https://books.example/'
        guide = self.data_root / 'service/native/site-guides/https-books.example.json'

        def workflows():
            return json.loads(guide.read_text()).get('guide', {}).get('workflows', []) if guide.exists() else []

        def ask(words, *calls):
            # TELL echoes the last tool result, not the initial prompt. Keep
            # the hostname out of the question so the guide is supplied on
            # open instead of up front. JSON decoding restores the same URL.
            script = json.dumps(calls)
            if words.startswith('TELL '):
                script = script.replace('books.example', r'books\u002eexample')
            self.run_item(m, words + (' CALL ' + script if calls else ''))
            def answer():
                return m.execute_script('''
                    const view = document.querySelector('[data-testid=conversation]');
                    if (document.querySelector('[data-testid=permission-allow]:not(:disabled)')) return 'approve';
                    const status = view?.querySelector('[data-testid=task-status]')?.dataset.status;
                    const text = [...document.querySelectorAll('[data-testid=turn-text]')].some(el => el.innerText);
                    if (status === 'failed') return 'failed';
                    return text && status === 'idle' ? 'done' : null;
                ''')
            for _ in range(6):
                try:
                    self.wait(answer, 'answer or approval', timeout=30)
                except AssertionError:
                    print('task state:', m.execute_script('''return [...document.querySelectorAll(
                        '[data-testid=task-status], [data-testid=turn-text], [data-testid=permission-prompt], [data-testid=turn-error], dialog[open]'
                    )].map(el => [el.dataset.testid, el.dataset.status, el.innerText.length])'''))
                    raise
                self.assertNotEqual(answer(), 'failed', 'scripted task failed: ' + words)
                if answer() == 'done':
                    return m.execute_script("return document.querySelector('[data-testid=conversation]').innerText")
                self.real_click(m, '[data-testid=permission-allow]')
            self.fail('too many approvals')

        opening = dict(name='pages__webpane_open', arguments=dict(url=url))
        ask('Visit the shop.', opening)
        self.wait(lambda: self.title(m) == 'front', 'shop open')
        self.words = 'quillfeather'
        self.submit(m)
        with self.subTest(outcome='one hand run'):
            self.wait(workflows, 'a saved hand workflow', timeout=5)
            one, = workflows()
            self.assertTrue(one['x-skink']['browsed'])
            self.assertEqual(one['x-skink']['runs'], 1)
            self.assertIn('{text}', json.dumps(one))
            self.assertNotIn(self.words, guide.read_text())
        # Snapshot this page before the next task replaces it. The fixture
        # page has stable refs; the scripted run takes a fresh snapshot too.
        outline = m.execute_async_script('''const done = arguments[0];
          window.skinkPaneHost.selected().browsingContext.currentWindowGlobal.getActor('SkinkPage')
            .sendQuery('Skink:Outline', {}).then(done, e => done({outline:String(e)}));''')['outline']
        with self.subTest(outcome='next task sees the hand steps'):
            shown = ask('TELL me about the shop.', opening)
            self.assertIn('Opened books.example', shown)
            self.assertIn('by hand', shown)
            self.assertIn('Search', shown)
            self.assertNotIn(self.words, shown)
        with self.subTest(outcome='one hand run and one AI run count together'):
            def step(role, action, **extra):
                ref = re.search(rf'{role} "Search".*\[ref=(e\d+)\]', outline)
                self.assertTrue(ref, outline)
                return dict(ref=ref[1], do=action, why='To look for a book', happens='It searches', effect='none', **extra)
            steps = [step('searchbox', 'type', text='ferns'), step('button', 'click')]
            ask('Find ferns.', opening, dict(name='pages__webpane_snapshot', arguments={}),
                dict(name='pages__webpane_act', arguments=dict(actions=steps)))
            self.wait(lambda: self.title(m) == 'Results' and self.value(m, '#box') == 'ferns', 'the AI search really ran')
            self.wait(lambda: workflows() and workflows()[0]['x-skink']['runs'] == 2, 'a repeat', timeout=5)
            one, = workflows()
            self.assertTrue(one['x-skink']['browsed'])

    def check_echo(self, navigate, *, start='/', framed=False, pending=False, restored=False):
        original = Shops.do_GET

        def get(handler):
            if handler.path == '/quillfeather':
                handler.answer(200, '''<button id=next onclick="this.textContent='Advanced'">Clear quillfeather</button>''')
            elif handler.path == '/item/12':
                handler.answer(200, '<form><label>Search <input id=box type=search></label><button id=go>Search</button></form>')
            else:
                original(handler)

        self.enterContext(mock.patch.object(Shops, 'do_GET', get))
        m = self.shop(memory='pending' if pending else 'installed', start=start, framed=framed, restored=restored)
        if restored:
            self.check_result_click(m, 0)
            return
        self.in_page(m, '#go', '''(() => {
            box.form.onsubmit = e => {
              e.preventDefault(); const url = '/' + box.form.querySelector('#box').value;
              if (NAVIGATE) location.assign(url);
              else { history.replaceState(null, '', url); document.title = 'answer'; }
            }; return true;
        })()'''.replace('NAVIGATE', str(navigate).lower()))
        self.click_page(m, '#box')
        self.press(m, *self.words)
        self.wait(lambda: self.value(m, '#box') == self.words, 'search typed')
        self.click_page(m, '#go')
        # /item/12 already has the same title as its result.
        self.wait(lambda: self.title(m) == 'answer' and m.execute_script(
            'return window.skinkPaneHost.selected().currentURI.filePath') == '/' + self.words, 'search result')
        if pending:
            (self.data_root / 'pending').unlink()
            self.wait_memory(m, 'installed')
        original_run = start == '/' and not framed and not pending
        if original_run:
            self.wait(self.episodes, 'positive control: original search learned', timeout=4)
            self.assertEqual([s['do'] for s in self.episodes()[0]['steps']], ['open', 'type', 'click'])
        self.check_result_click(m, int(original_run))

    def check_result_click(self, m, expected):
        self.assertEqual(m.execute_script('return window.skinkPaneHost.selected().currentURI.filePath'), '/' + self.words)
        time.sleep(1)
        self.click_page(m, '#next')
        self.wait(lambda: self.in_page(m, '#next', 'box.textContent') == 'Advanced', 'clicked result')
        time.sleep(1)
        self.assertEqual(len(self.episodes()), expected, self.episodes())
        self.assertNotIn(self.words, str(self.episodes()).lower())

    def test_unobserved_path_echo(self):
        self.check_echo(True, start='/item/12')

    def test_pending_memory_echo(self):
        self.check_echo(True, pending=True)

    def test_frame_echo(self):
        self.check_echo(True, framed=True)

    def test_restored_echo(self):
        self.check_echo(True, start='/quillfeather', restored=True)

    def test_navigated_echo(self):
        self.check_echo(True)

    def test_history_echo(self):
        self.check_echo(False)

    def test_private_search_stays_in_page(self):
        self.check_private_search(self.shop())

    def test_only_the_persons_steps(self):
        m = self.shop()
        pressed = m.execute_async_script(r'''
          const done = arguments[0];
          (async () => {
            const actor = window.skinkPaneHost.selected().browsingContext.currentWindowGlobal.getActor('SkinkPage');
            const {outline} = await actor.sendQuery('Skink:Outline', {});
            const ref = outline.match(/"Next".*\[ref=(e\d+)\]/)[1];
            const {targets: [expect]} = await actor.sendQuery('Skink:ActTargets', [ref]);
            return (await actor.sendQuery('Skink:ActStep', {step:{ref, do:'click'}, expect, approved:true})).ok;
          })().then(done, e => done(String(e)));
        ''')
        self.assertIs(pressed, True)
        self.wait(lambda: self.in_page(m, '#next', 'box.textContent') == 'Advanced', 'Skink really clicked Next')
        self.submit(m)
        self.wait(self.episodes, 'only the subsequent human submit', timeout=4)
        self.assertEqual([s.get('name') for e in self.episodes() for s in e['steps']], [None, 'Search', 'Search'])

    def test_visiting_and_signing_in_teach_nothing(self):
        m = self.shop()
        time.sleep(1)
        self.assertFalse(self.episodes())
        self.click_page(m, '#secret')
        self.press(m, *self.words)
        self.wait(lambda: self.value(m, '#secret') == self.words, 'password entered')
        self.click_page(m, '#login')
        self.wait(lambda: self.title(m) == 'Submitted', 'password form submitted')
        time.sleep(1)
        self.assertFalse(self.episodes())
        self.assertFalse(m.execute_script("return window.messages.some(([name]) => name === 'Skink:Observed')"))
        self.submit(m)
        self.wait(self.episodes, 'positive control on the same page', timeout=4)

    def no_observation(self, **options):
        m = self.shop(**options)
        self.submit(m)
        time.sleep(1)
        self.assertFalse(self.episodes())
        self.assertFalse(m.execute_script("return window.messages.some(([name]) => name === 'Skink:Observed')"))

    def test_memory_unavailable(self):
        self.no_observation(memory='offline')

    def test_memory_unknown(self):
        self.no_observation(memory='pending')

    def test_switch_off(self):
        self.no_observation(enabled=False)

    def submit(self, m):
        self.click_page(m, '#box')
        self.press(m, *self.words)
        self.wait(lambda: self.value(m, '#box') == self.words, 'typed in the search box')
        self.click_page(m, '#go')
        self.wait(lambda: m.execute_script('return window.skinkPaneHost.selected()?.contentTitle') == 'Results', 'trusted submit')

    def test_search_by_hand(self):
        m = self.shop()
        self.submit(m)
        time.sleep(1)
        messages = m.execute_script('return window.messages')
        self.assertIn('Skink:Input', [name for name, _ in messages])
        with self.subTest(boundary='page messages'):
            self.assertEqual([name for name, data in messages if self.words in data.lower()], ['SkinkSearch:Submitted'])
        with self.subTest(boundary='episode'):
            self.assertEqual(len(self.episodes()), 1, 'a search by hand reaches the agent once')
            episode, = self.episodes()
            self.assertEqual(set(episode), {'action', 'generation', 'origin', 'steps'})
            self.assertEqual(episode['action'], 'learn')
            self.assertEqual(episode['generation'], '')
            self.assertEqual(episode['origin'], self.origin)
            self.assertEqual(episode['steps'], [
                {'do': 'open', 'path': '/books.html'},
                {'do': 'type', 'role': 'searchbox', 'name': 'Search'},
                {'do': 'click', 'role': 'button', 'name': 'Search'},
            ])
        self.quit_app(m)
        self.assertFalse((self.data_root / 'leak').exists(), 'typed words reached the agent')
        files = [p for p in self.root.rglob('*') if p.is_file() and not p.is_symlink()
                 and '/Contents/' not in str(p)]
        files.append(self.output / f'{self._testMethodName}.log')
        self.assertEqual([p.name for p in files if any(self.words.encode(enc) in p.read_bytes().lower()
                                                      for enc in ('utf-8', 'utf-16-le'))], [])


def load_tests(loader, tests, pattern):
    return unittest.TestSuite(Episodes(name) for name in loader.getTestCaseNames(Episodes) if name in Episodes.__dict__)


if __name__ == '__main__':
    Episodes.app_src = Path(sys.argv[1])
    if not executable(Episodes.app_src).is_file():
        sys.exit('expected the packaged app')
    output, rest = take_option(sys.argv[2:], '--output')
    Episodes.output = Path(output) if output else Path(__file__).resolve().parents[1] / 'dist/e2e-results'
    Episodes.output.mkdir(parents=True, exist_ok=True)
    unittest.main(argv=['test_ui_episodes', *rest], verbosity=2)
