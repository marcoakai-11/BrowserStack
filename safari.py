"""Single real-device session. Public pages only. No form submission or login."""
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


def check(session):
    def post(endpoint, data):
        return command('POST', session + endpoint, data)

    def script(code):
        return post('/execute/sync', {'script': code, 'args': []})

    def visible(name):
        end = time.monotonic() + 18
        while time.monotonic() < end:
            nodes = post('/elements', {'using': 'css selector', 'value': '[data-testid="' + name + '"]'})
            for node in nodes:
                element = '/element/' + node[ELEMENT]
                rect = command('GET', session + element + '/rect')
                if rect['width'] > 0 and rect['height'] > 0:
                    return element
            time.sleep(.35)
        raise RuntimeError('Missing control ' + name)

    def click(name):
        post(visible(name) + '/click', {})

    def layout(label):
        data = script('return [location.origin, innerWidth, document.documentElement.scrollWidth, navigator.userAgent.includes("iPhone")]')
        if data[0] != ORIGIN or not data[3] or data[2] > data[1] + 1:
            raise RuntimeError('Unexpected browser or horizontal overflow')
        print('PASS', label)

    post('/url', {'url': ORIGIN + '/'})
    visible('oidc-sign-in')
    visible('oidc-sign-up')
    layout('Accesso')
    click('forgot-password')
    visible('recovery-email')
    layout('Recupero')
    click('recovery-back')
    visible('oidc-sign-in')
    layout('Ritorno')
    post('/refresh', {})
    visible('oidc-sign-in')
    layout('Ricarica')


def main():
    caps = {'browserName': 'Safari', 'bstack:options': {
        'deviceName': 'iPhone 14', 'osVersion': '18', 'realMobile': 'true',
        'projectName': 'Myrava public', 'buildName': 'Safari ' + os.environ.get('GITHUB_RUN_ID', 'manual'),
        'sessionName': 'Public navigation', 'video': True, 'networkLogs': False}}
    response = command('POST', '', {'capabilities': {'alwaysMatch': caps, 'firstMatch': [{}]}})
    sid = response['sessionId']
    if not re.fullmatch('[a-zA-Z0-9_-]+', sid):
        raise RuntimeError('Invalid session identifier')
    session = '/' + sid
    passed = False
    try:
        check(session)
        passed = True
    finally:
        try:
            status = {'action': 'setSessionStatus', 'arguments': {'status': 'passed' if passed else 'failed',
                      'reason': 'Public navigation ' + ('passed' if passed else 'failed')}}
            command('POST', session + '/execute/sync', {'script': 'browserstack_executor: ' + json.dumps(status), 'args': []})
        finally:
            command('DELETE', session)


if __name__ == '__main__':
    try:
        main()
    except RuntimeError as error:
        raise SystemExit(str(error)) from None
    except Exception as error:
        raise SystemExit('WebDriver failure: ' + type(error).__name__) from None
