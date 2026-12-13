// Node 22.18+ or 24: node --test tests/mail-privacy.test.mjs
// Run the handlers with in-memory bindings. No Worker deployment or live deliveries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const stubs = new Map([
    ['hono', 'export const Context = null;'],
    ['../types', 'export const HonoCustomType = null, Bindings = null;'],
    ['../models', 'export const WebhookMail = null, AdminWebhookSettings = null;'],
    ['../constants', 'export const CONSTANTS = { WEBHOOK_KV_SETTINGS_KEY: "admin" };'],
    ['../utils', 'export const getBooleanValue = v => v === true || v === "true";'],
    ['postal-mime', 'export default { parse() { throw Error("unexpected mail parsing"); } };'],
    ['../telegram_api', 'export const sendMailToTelegram = async c => c.env.notified.push("telegram");'],
    ['../mails_api/webhook_settings', 'export const trigerWebhook = async c => c.env.notified.push("webhook");'],
    ['./auto_reply', 'export const auto_reply = async (_, env) => env.notified.push("reply");']
]);
const hooks = registerHooks({
    resolve(specifier, context, next) {
        if (!stubs.has(specifier)) return next(specifier, context);
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stubs.get(specifier)) };
    }
});
const { default: webhooks } = await import('../src/mails_api/webhook_settings.ts');
const { email } = await import('../src/email/index.ts');
hooks.deregister();

const user = 'owner@inbox.invalid';
function context() {
    return {
        get: () => ({ address: user }),
        env: {
            ENABLE_WEBHOOK: true,
            KV: { get: async key => key === 'admin' ? { allowList: [user] } : null },
            DB: { prepare: () => assert.fail('no inbox access permitted') }
        },
        json: value => Response.json(value),
        text: (value, status) => new Response(value, { status })
    };
}

test('webhook test renders all default fields using only synthetic mail', async t => {
    const c = context();
    const settings = await (await webhooks.getWebhookSettings(c)).json();
    c.req = { json: async () => ({ ...settings, url: 'https://sink.invalid/' }) };
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }));
    assert.equal((await webhooks.testWebhookSettings(c)).status, 200);
    assert.equal(fetch.mock.callCount(), 1);
    const { body } = fetch.mock.calls[0].arguments[1];
    assert.ok(!body.includes(user));
    const mail = JSON.parse(body);
    assert.equal(mail.from, 'sender@example.invalid');
    assert.equal(mail.to, 'recipient@example.invalid');
    assert.ok(JSON.parse(mail.headers).some(h => h.value === mail.subject));
    assert.ok(mail.raw.endsWith(mail.parsedText));
});

test('read, save and test respect the same disabled and non-member states', async t => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected HTTP'));
    for (const handler of Object.values(webhooks)) {
        const c = context();
        c.env.ENABLE_WEBHOOK = false;
        assert.equal((await handler(c)).status, 403);
        c.env.ENABLE_WEBHOOK = true;
        c.env.KV.get = async () => ({ allowList: [] });
        assert.equal((await handler(c)).status, 403);
        delete c.env.KV;
        assert.equal((await handler(c)).status, 400);
    }
    assert.equal(fetch.mock.callCount(), 0);
});

for (const success of [false, true]) {
    test('inbound message: storage success = ' + success, async t => {
        const rejected = [];
        const log = t.mock.method(console, 'error', () => {});
        const env = {
            DB: { prepare: () => ({ bind: () => ({ run: async () => ({ success }) }) }) },
            notified: []
        };
        await email({
            from: 'sender@example.invalid', to: user, raw: 'synthetic',
            headers: new Headers(), setReject: reason => rejected.push(reason)
        }, env, {});
        assert.deepEqual(env.notified, success ? ['telegram', 'webhook', 'reply'] : []);
        assert.equal(rejected.length, success ? 0 : 1);
        assert.ok(!JSON.stringify([rejected, log.mock.calls.map(c => c.arguments)]).includes(user));
    });
}
