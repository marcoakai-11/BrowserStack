"""Real-device navigation matrix. Public pages only. No form submission or login."""
import base64
import http.client
import json
import os
import re
import time

ORIGIN = 'https://app.myrava.ch'
ELEMENT = 'element-6066-11e4-a52e-4f735466cecf'


def command(method, path, payload=None):
    auth = os.environ['BROWSERSTACK_USERNAME'] + ':' + os.environ['BROWSERSTACK_ACCESS_KEY']
    conn = http.client.HTTPSConnection('hub-cloud.browserstack.com', timeout=90)
    try:
        conn.request(method, '/wd/hub/session' + path, None if payload is None else json.dumps(payload),
                     {'Content-Type': 'application/json', 'Authorization': 'Basic ' + base64.b64encode(auth.encode()).decode()})
        result = conn.getresponse()
        if result.status not in (200, 201, 204):
            raise RuntimeError('BrowserStack WebDriver HTTP ' + str(result.status))
        return json.loads(result.read() or b'{}').get('value')
    finally:
        conn.close()


def check(session, device):
    def post(endpoint, data):
        return command('POST', session + endpoint, data)

    def script(code):
        return post('/execute/sync', {'script': code, 'args': []})

    def visible(name):
        end = time.monotonic() + 32
        while time.monotonic() < end:
            nodes = post('/elements', {'using': 'css selector', 'value': '[data-testid="' + name + '"]'})
            for node in nodes:
                element = '/element/' + node[ELEMENT]
                rect = command('GET', session + element + '/rect')
                if rect['width'] > 0 and rect['height'] > 0:
                    return element
            time.sleep(.35)
        print('QA: diagnostic ready state, origin, body length, scripts, controls, locks, user agent OS, relative route, error screen, width',script("""return [document.readyState,location.origin==='https://app.myrava.ch',document.body.innerText.length,document.scripts.length,document.querySelectorAll('[data-testid]').length,!!navigator.locks,navigator.userAgent.match(/OS [0-9_]+/)?.[0],location.pathname==='/',/error|problema|riprova/i.test(document.body.innerText),innerWidth]"""),flush=True)
        raise RuntimeError('Missing control ' + name)

    def click(name):
        post(visible(name) + '/click', {})

    def layout(label):
        data = script('return [location.origin, innerWidth, document.documentElement.scrollWidth, navigator.userAgent.includes("iPhone")]')
        if data[0] != ORIGIN or data[3] != device.startswith('iPhone') or data[2] > data[1] + 1:
            raise RuntimeError('Unexpected browser or horizontal overflow')
        print('PASS',device,label, 'width',data[1], 'scroll',data[2],flush=True)

    post('/url', {'url': ORIGIN + '/'})
    visible('oidc-sign-in')
    visible('oidc-sign-up')
    layout('Accesso')
    caps = script("""return [!!navigator.locks, !!navigator.serviceWorker, !!window.BroadcastChannel,
      !!navigator.mediaDevices, !!document.querySelector('link[rel="manifest"]'),
      Math.round(performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd || 0)]""")
    print('QA:', device, 'locks worker channel media manifest DCL(ms)', caps, flush=True)
    click('forgot-password')
    visible('recovery-email')
    layout('Recupero')
    click('recovery-email')
    post(visible('recovery-email') + '/value', {'text':'qa@example.invalid','value':list('qa@example.invalid')})
    if not script("""return document.querySelector('[data-testid="recovery-email"]').value === 'qa@example.invalid'"""):
        raise RuntimeError('Input not preserved')
    layout('Input')
    print('QA:',device,'keyboard viewport',script("return [innerHeight,Math.round(visualViewport.height)]"),flush=True)
    script("document.activeElement.blur();")
    click('recovery-back')
    visible('oidc-sign-in')
    layout('Ritorno')
    post('/refresh', {})
    visible('oidc-sign-in')
    layout('Ricarica')


def run(device,version,browser):
    caps = {'browserName': browser, 'bstack:options': {
        'deviceName': device, 'osVersion': version, 'realMobile': 'true',
        'projectName': 'Myrava public', 'buildName': 'Safari ' + os.environ.get('GITHUB_RUN_ID', 'manual'),
        'sessionName': 'Public navigation', 'video': True, 'networkLogs': False}}
    response = command('POST', '', {'capabilities': {'alwaysMatch': caps, 'firstMatch': [{}]}})
    sid = response['sessionId']
    if not re.fullmatch('[a-zA-Z0-9_-]+', sid):
        raise RuntimeError('Invalid session identifier')
    session = '/' + sid
    passed = False
    try:
        check(session,device)
        passed = True
    finally:
        try:
            status = {'action': 'setSessionStatus', 'arguments': {'status': 'passed' if passed else 'failed',
                      'reason': 'Public navigation ' + ('passed' if passed else 'failed')}}
            command('POST', session + '/execute/sync', {'script': 'browserstack_executor: ' + json.dumps(status), 'args': []})
        finally:
            command('DELETE', session)


if __name__ == '__main__':
    failed = []
    for device, version, browser in [('iPhone SE 2022','16','Safari'),('iPhone SE 2022','18','Safari')]:
        try:
            print('QA: requesting',device,version,browser,flush=True)
            run(device,version,browser)
        except Exception as error:
            failed.append(device)
            print('QA: FAIL',device,str(error) if type(error) == RuntimeError else type(error).__name__,flush=True)
    if failed:
        raise SystemExit('Failed devices: '+', '.join(failed))
