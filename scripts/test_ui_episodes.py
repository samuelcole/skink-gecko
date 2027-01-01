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
        if m['params'].get('action') == 'site_search_clear':
            open(data + '/cleared-guides', 'w').close()
            out(id=m['id'], result={})
        elif m['params'].get('name') == 'memory_clear_browsing':
            open(data + '/tried-memory', 'w').close()
            out(id=m['id'], error={'code': -32603, 'message': 'failed clear'})
        elif os.path.exists(data + '/offline'):
            out(id=m['id'], error={'code': -32603, 'message': 'offline'})
        elif not os.path.exists(data + '/pending'):
            out(id=m["id"], result={})
        continue
    if method == "skink/site-episode":
        if m['params']['action'] == 'start':
            out(id=m['id'], result={'generation': ''})
            continue
        with open(data + "/episodes", "a") as f: print(json.dumps(m["params"]), file=f)
        if m['params']['action'] == 'observe' and os.path.exists(data + '/lost-reply'):
            out(id=m['id'], error={'code': -32603, 'message': 'lost reply'})
        else:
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

    def shop(self, memory='installed', enabled=True, visits=False, several=False, front=False):
        form = '''<button id=next onclick="this.textContent='Advanced'">Next</button>
          <form autocomplete=off onsubmit="event.preventDefault(); document.title='Submitted'">
            <label>Private <input type=password id=secret name=p></label>
            <button type=button id=eye onclick="document.querySelector('#secret').type='text'">Show</button>
            <label>Card <input autocomplete=cc-number id=card></label>
            <label>Code <input autocomplete=one-time-code id=code></label><button id=login>Sign in</button>
          </form><form autocomplete=off onsubmit="event.preventDefault(); document.title='Results'">
          <label>Search <input id=box name=q type=search></label><button id=go>Search</button>
          </form>'''
        if not front:
            form += "<script>history.replaceState(null, '', '/books.html?q=old#ignored')</script>"
        self.enterContext(mock.patch.dict(SITES, books=(form, None)))
        self.origin = 'https://books.example'
        self.words = 'quillfeather'
        m = self.run_app(True, agent=AGENT, memory='stand-in', files={memory: True}, extra_prefs={
            **self.shop_prefs(), 'skink.ui.siteEpisodes': enabled, 'skink.ui.siteGuides': True,
            'skink.ui.siteLearning': True, 'skink.ui.browsingMemory': visits, 'skink.tasks.several': several,
            'skink.test.episodeIdleMs': 300,
        })
        self.public_shop(m)
        self.wait_agent_ready(m)
        self.wait_memory(m, {'offline': 'start', 'pending': 'checking'}.get(memory, 'installed'))
        self.ask_scripted_calls(m, [['webpane_open', {'url': self.origin + '/'}]], same_task=False)
        self.wait(lambda: self.title(m) == 'front', 'the bookshop')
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
        form = '''<label>Private <input id=secret type=password></label>
            <form autocomplete=off onsubmit="event.preventDefault(); document.title='Results'">
            <label>Search <input id=box name=q type=search></label><button id=go>Search</button></form>'''
        self.enterContext(mock.patch.dict(SITES, books=(form, None)))
        m = self.run_app(True, scripted_model=True, memory='stand-in', extra_prefs={
            **self.shop_prefs(), 'skink.ui.siteEpisodes': True, 'skink.ui.siteGuides': True,
            # Learning steps by hand requires single-task mode.
            'skink.tasks.several': False, 'skink.ui.siteLearning': True, 'skink.test.episodeIdleMs': 300,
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
        self.click_page(m, '#secret')
        self.press(m, *'violetpebble')
        self.wait(lambda: self.value(m, '#secret') == 'violetpebble', 'password entered')
        self.submit(m)
        with self.subTest(outcome='one hand run'):
            self.wait(workflows, 'a saved hand workflow', timeout=5)
            one, = workflows()
            self.assertTrue(one['x-skink']['browsed'])
            self.assertEqual(one['x-skink']['runs'], 1)
            self.assertIn('{text}', json.dumps(one))
            self.assertNotIn(self.words, guide.read_text())
            self.assertNotIn('violetpebble', guide.read_text())
            self.assertNotIn('Private', json.dumps(one))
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

    def check_next_page(self, password):
        original = Shops.do_GET
        def get(handler):
            if handler.path == '/results':
                handler.answer(200, '''<button id=next onclick="this.textContent='Advanced'">Next</button>''')
            else:
                original(handler)
        self.enterContext(mock.patch.object(Shops, 'do_GET', get))
        m = self.shop()
        field = '#secret' if password else '#box'
        self.in_page(m, field, '''(() => {
            box.form.onsubmit = e => { e.preventDefault(); location.assign('/results'); }; return true;
        })()''')
        self.click_page(m, field)
        self.press(m, *self.words)
        self.wait(lambda: self.value(m, field) == self.words, 'typed')
        if password:
            self.press(m, 'Enter')
        else:
            self.click_page(m, '#go')
        self.wait(lambda: self.title(m) == 'answer', 'result page')
        time.sleep(.5)
        self.click_page(m, '#next')
        self.wait(lambda: self.in_page(m, '#next', 'box.textContent') == 'Advanced', 'clicked result')
        self.wait(lambda: any(e['steps'][0]['path'] == '/results' for e in self.episodes()), 'result step', timeout=4)
        self.assertEqual([s.get('name') for e in self.episodes() for s in e['steps']],
                         ([] if password else [None, 'Search', 'Search']) + [None, 'Next'])

    def test_search_then_next_page(self):
        self.check_next_page(False)

    def test_return_in_password(self):
        self.check_next_page(True)

    def test_private_search_stays_in_page(self):
        self.check_private_search(self.shop(visits=True))

    def test_only_the_persons_steps(self):
        m = self.shop()
        pressed = m.execute_async_script(r'''
          const done = arguments[0];
          (async () => {
            const actor = window.skinkPaneHost.selected().browsingContext.currentWindowGlobal.getActor('SkinkPage');
            const {outline} = await actor.sendQuery('Skink:Outline', {});
            const ref = outline.match(/"Next".*\[ref=(e\d+)\]/)[1];
            const {targets: [expect]} = await actor.sendQuery('Skink:ActTargets', {refs: [ref]});
            return (await actor.sendQuery('Skink:ActStep', {step:{ref, do:'click'}, expect, approved:true})).ok;
          })().then(done, e => done(String(e)));
        ''')
        self.assertIs(pressed, True)
        self.wait(lambda: self.in_page(m, '#next', 'box.textContent') == 'Advanced', 'Skink really clicked Next')
        self.submit(m)
        self.wait(self.episodes, 'only the subsequent human submit', timeout=4)
        self.assertEqual([s.get('name') for e in self.episodes() for s in e['steps']], [None, 'Search', 'Search'])

    def check_password(self, reveal=False):
        m = self.shop()
        time.sleep(.5)
        self.assertFalse(self.episodes(), 'a visit alone')
        if reveal:
            self.click_page(m, '#eye')
            self.wait(lambda: self.in_page(m, '#secret', 'box.type') == 'text', 'password shown')
        values = {'#secret': 'violetpebble', '#card': '4111111111111111', '#code': '842179'}
        for selector, value in values.items():
            self.click_page(m, selector)
            self.press(m, *value)
            self.wait(lambda: self.value(m, selector) == value, 'field filled')
        self.click_page(m, '#login')
        self.wait(lambda: self.title(m) == 'Submitted', 'form submitted')
        time.sleep(1)
        messages = m.execute_script('return window.messages')
        for value in values.values():
            self.assertNotIn(value, str(messages) + str(self.episodes()))
        self.assertEqual([s['name'] for e in self.episodes() for s in e['steps'][1:]],
                         (['Show'] if reveal else []) + ['Card', 'Code', 'Sign in'])
        self.assertFalse(any(name == 'Skink:EpisodeEdited' for name, _ in messages))

    def test_blur_password(self):
        self.check_password()

    def test_blur_revealed_password(self):
        self.check_password(reveal=True)

    def no_observation(self, **options):
        m = self.shop(**options)
        self.submit(m)
        time.sleep(1)
        self.assertFalse(self.episodes())
        self.assertFalse(m.execute_script("return window.messages.some(([name]) => name === 'Skink:Observed')"))

    def test_memory_unavailable(self):
        self.no_observation(memory='offline', visits=True)

    def test_memory_unknown(self):
        self.no_observation(memory='pending', visits=True)

    def test_stay_without_a_search(self):
        m = self.shop(visits=True)
        stays = lambda: [e for e in self.episodes() if e.get('observation', {}).get('kind') == 'stay']
        # Skink opened it. Prove the AI-only control for a full dwell interval.
        time.sleep(31)
        self.assertFalse(stays())
        self.click_page(m, '#box')
        self.wait(lambda: self.in_page(m, '#box', 'box.matches(":focus")'), 'the person took the page')
        time.sleep(28)
        self.assertFalse(stays(), 'a short look does not count')
        self.wait(stays, 'a visit without a search or link', timeout=8)
        visit, = stays()
        self.assertEqual(visit['origin'], self.origin)
        observation = visit['observation']
        self.assertEqual(set(observation), {'kind', 'chatId', 'at', 'text'})
        self.assertEqual(observation['text'], 'Visited books.example.')
        self.assertTrue(observation['chatId'])
        self.assertRegex(observation['at'], r'T\d\d:\d\d:\d\d[+-]\d\d:\d\d$')

    def test_stay_on_front_page(self):
        m = self.shop(visits=True, front=True)
        self.click_page(m, '#box')
        stays = lambda: [e for e in self.episodes() if e.get('observation', {}).get('kind') == 'stay']
        self.wait(stays, 'a stay at the site root', timeout=38)
        visit, = stays()
        self.assertEqual(visit['observation']['title'], 'front')
        self.assertEqual(visit['observation']['text'], 'Visited books.example.')

    def test_several_tasks_without_visits(self):
        self.no_observation(several=True)

    def test_several_tasks_same_site(self):
        m = self.shop(several=True, visits=True)
        owner = lambda: m.execute_script('return window.skinkPaneHost.selected()?.skinkChat?.task')
        first = owner()
        self.assertTrue(first)
        self.words = 'linen'
        self.submit(m)
        self.ask_scripted_calls(m, [['webpane_open', {'url': self.origin + '/'}]], same_task=False)
        self.wait(lambda: self.title(m) == 'front' and owner() != first, 'second bookshop')
        second = owner()
        self.assertTrue(second)
        self.words = 'paper'
        self.submit(m)
        self.wait(lambda: len(self.episodes()) >= 2, 'a visit for each task', timeout=22)
        a, b = self.episodes()
        for visit, task, words, other in [(a, first, 'linen', 'paper'), (b, second, 'paper', 'linen')]:
            self.assertEqual(visit['action'], 'observe')
            self.assertEqual(visit['observation']['chatId'], task)
            self.assertIn(words, visit['observation']['text'])
            self.assertNotIn(other, visit['observation']['text'])

    def test_transfer_and_clear_during_a_search(self):
        m = self.shop(several=True, visits=True)
        self.words = 'linen'
        self.submit(m)
        # Reproduce adoptPage's ownership change without loading a new document.
        # Move back before replaying a late input: owner and global match again,
        # so only the episode id can distinguish it from a fresh search.
        owner = m.execute_script('''
          const host = window.skinkPaneHost, pane = host.selected().skinkChat;
          const old = pane.task, global = pane.browser.browsingContext.currentWindowGlobal;
          const input = window.messages.filter(([name]) => name === 'Skink:Observed')
            .map(([, data]) => JSON.parse(data)).find(data => data.search);
          window.lateInput = () => pane.observeStep(global, {...input, search: 'late'});
          for (const task of ['temporary', old]) {
            const from = pane.task;
            pane.task = task;
            host.adopt(from, task);
            pane.report();
          }
          return input?.episode && old;
        ''')
        self.assertTrue(owner)
        self.wait(lambda: self.episodes(), 'the original visit on transfer')
        visit, = self.episodes()
        self.assertEqual(visit['observation']['chatId'], owner)
        self.assertIn('linen', visit['observation']['text'])
        self.wait(lambda: self.title(m) == 'Results', 'the same document back')
        self.click_page(m, '#box')
        self.press(m, 's')
        self.click_page(m, '#go')
        self.wait(lambda: m.execute_script('''return window.messages.some(([name, data]) =>
            name === 'Skink:Observed' && JSON.parse(data).search === 'linens')'''), 'fresh episode')
        m.execute_script('''window.lateInput();
          Services.obs.notifyObservers(null, 'browser:purge-sessionStorage', null);''')
        self.wait(lambda: (self.data_root / 'tried-memory').exists(), 'history clear')
        time.sleep(16)  # past the buffer's 15-second flush
        self.assertEqual(self.episodes(), [visit])

    def test_several_tasks_front_page_stay(self):
        m = self.shop(several=True, visits=True, front=True)
        self.click_page(m, '#box')
        focused = lambda: self.in_page(m, '#box', 'box.matches(":focus")')
        self.wait(focused, 'the person took the page')
        time.sleep(35)
        self.assertTrue(focused())
        self.assertEqual(self.title(m), 'front')
        visit, = self.episodes()
        self.assertEqual(visit['observation']['kind'], 'stay')
        self.assertEqual(visit['observation']['title'], 'front')
        self.assertEqual(visit['observation']['chatId'],
                         m.execute_script('return window.skinkPaneHost.selected().skinkChat.task'))

    def test_switch_off(self):
        self.no_observation(enabled=False)

    def submit(self, m):
        self.click_page(m, '#box')
        self.press(m, *self.words)
        self.wait(lambda: self.value(m, '#box') == self.words, 'typed in the search box')
        self.click_page(m, '#go')
        self.wait(lambda: m.execute_script('return window.skinkPaneHost.selected()?.contentTitle') == 'Results', 'trusted submit')

    def check_clear_without_memory(self, memory):
        m = self.shop(memory=memory, visits=True)
        m.execute_script('''Services.prefs.setBoolPref('skink.ui.browsingMemory.used', true);
            Services.obs.notifyObservers(null, 'browser:purge-sessionStorage', null);''')
        self.wait(lambda: (self.data_root / 'cleared-guides').exists(), 'guide clearing despite memory failure', timeout=5)
        if memory == 'installed':
            self.wait(lambda: (self.data_root / 'tried-memory').exists(), 'attempted memory removal')
        self.wait(lambda: not m.execute_script("return Services.prefs.getBoolPref('skink.ui.siteGuides.cleared', false)"), 'guides cleared')
        self.assertTrue(m.execute_script("return Services.prefs.getBoolPref('skink.ui.browsingMemory.cleared', false)"))

    def test_clear_guides_offline(self):
        self.check_clear_without_memory('offline')

    def test_clear_guides_failed_erase(self):
        self.check_clear_without_memory('installed')

    def test_clear_after_lost_visit_reply(self):
        m = self.shop(visits=True)
        (self.data_root / 'lost-reply').touch()
        self.submit(m)
        self.wait(lambda: any(e['action'] == 'observe' for e in self.episodes()), 'the visit', timeout=25)
        # A second round trip ensures the failed save reply was read first.
        self.click_page(m, '#next')
        self.wait(lambda: any(s.get('name') == 'Next' for e in self.episodes() for s in e.get('steps', [])), 'next episode')
        m.execute_script("Services.obs.notifyObservers(null, 'browser:purge-sessionStorage', null)")
        self.wait(lambda: (self.data_root / 'tried-memory').exists(), 'erase even an unacknowledged visit', timeout=5)

    def test_search_remembered_separately(self):
        m = self.shop(visits=True)
        self.submit(m)
        self.wait(lambda: any(e['action'] == 'observe' for e in self.episodes()), 'the visit', timeout=25)
        visit, = [e for e in self.episodes() if e['action'] == 'observe']
        self.assertEqual(visit['origin'], self.origin)
        self.assertEqual(visit['generation'], '')
        self.assertTrue(visit['observation']['chatId'])
        self.assertIn(self.words, visit['observation']['text'])
        self.assertNotIn('?', visit['observation']['text'])
        guide, = [e for e in self.episodes() if e['action'] == 'learn']
        self.assertNotIn(self.words, str(guide))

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
