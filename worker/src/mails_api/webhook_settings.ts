import { Context } from "hono";
import { HonoCustomType } from "../types";
import { CONSTANTS } from "../constants";
import { AdminWebhookSettings, WebhookMail } from "../models";
import { getBooleanValue } from "../utils";
import PostalMime from 'postal-mime';


class WebhookSettings {
    url: string = ''
    method: string = 'POST'
    headers: string = JSON.stringify({
        "Content-Type": "application/json"
    }, null, 2)
    body: string = JSON.stringify({
        "from": "${from}",
        "to": "${to}",
        "headers": "${headers}",
        "subject": "${subject}",
        "raw": "${raw}",
        "parsedText": "${parsedText}",
    }, null, 2)
}


async function webhookAccessError(c: Context<HonoCustomType>): Promise<Response | undefined> {
    if (!c.env.KV) {
        return c.text("KV is not available", 400);
    }
    if (!getBooleanValue(c.env.ENABLE_WEBHOOK)) {
        return c.text("Webhook is disabled", 403);
    }
    const { address } = c.get("jwtPayload")
    const adminSettings = await c.env.KV.get<AdminWebhookSettings>(CONSTANTS.WEBHOOK_KV_SETTINGS_KEY, "json");
    if (!address || !Array.isArray(adminSettings?.allowList) || !adminSettings.allowList.includes(address)) {
        return c.text("Webhook settings is not allowed for this user", 403);
    }
    return undefined;
}

async function getWebhookSettings(c: Context<HonoCustomType>): Promise<Response> {
    const denied = await webhookAccessError(c);
    if (denied) return denied;
    const { address } = c.get("jwtPayload");
    const settings = await c.env.KV.get<WebhookSettings>(
        `${CONSTANTS.WEBHOOK_KV_USER_SETTINGS_KEY}:${address}`, "json"
    ) || new WebhookSettings();
    return c.json(settings);
}


async function saveWebhookSettings(c: Context<HonoCustomType>): Promise<Response> {
    const denied = await webhookAccessError(c);
    if (denied) return denied;
    const { address } = c.get("jwtPayload");
    const settings = await c.req.json<WebhookSettings>();
    await c.env.KV.put(
        `${CONSTANTS.WEBHOOK_KV_USER_SETTINGS_KEY}:${address}`,
        JSON.stringify(settings));
    return c.json({ success: true })
}

async function sendWebhook(settings: WebhookSettings, formatMap: WebhookMail): Promise<{ success: boolean, message?: string }> {
    // send webhook
    let body = settings.body;
    for (const key of Object.keys(formatMap)) {
        /* eslint-disable no-useless-escape */
        body = body.replace(
            new RegExp(`\\$\\{${key}\\}`, "g"),
            JSON.stringify(
                formatMap[key as keyof WebhookMail]
            ).replace(/^"(.*)"$/, '\$1')
        );
        /* eslint-enable no-useless-escape */
    }
    const response = await fetch(settings.url, {
        method: settings.method,
        headers: JSON.parse(settings.headers),
        body: body
    });
    if (!response.ok) {
        return { success: false, message: `send webhook error: ${response.status}` };
    }
    return { success: true }
}

export async function trigerWebhook(
    c: Context<HonoCustomType>,
    address: string,
    raw_mail: string
): Promise<void> {
    if (!c.env.KV || !getBooleanValue(c.env.ENABLE_WEBHOOK)) {
        return
    }
    const adminSettings = await c.env.KV.get<AdminWebhookSettings>(CONSTANTS.WEBHOOK_KV_SETTINGS_KEY, "json");
    if (!adminSettings?.allowList.includes(address)) {
        return;
    }
    const settings = await c.env.KV.get<WebhookSettings>(
        `${CONSTANTS.WEBHOOK_KV_USER_SETTINGS_KEY}:${address}`, "json"
    );
    if (!settings) {
        return;
    }
    const parsedEmail = await PostalMime.parse(raw_mail);
    const res = await sendWebhook(settings, {
        from: parsedEmail.from.address || "",
        to: address,
        headers: JSON.stringify(parsedEmail.headers),
        subject: parsedEmail.subject || "",
        raw: raw_mail,
        parsedText: parsedEmail.text || parsedEmail.html || ""
    });
    if (!res.success) {
        console.log(res.message);
    }
}

async function testWebhookSettings(c: Context<HonoCustomType>): Promise<Response> {
    const denied = await webhookAccessError(c);
    if (denied) return denied;
    const settings = await c.req.json<WebhookSettings>();
    // Test a new destination without reading the inbox or sharing the user's address.
    const from = "sender@example.invalid";
    const to = "recipient@example.invalid";
    const subject = "Webhook test";
    const parsedText = "This is a synthetic message. No inbox content was used.";
    const headers = [
        { key: "from", value: from },
        { key: "to", value: to },
        { key: "subject", value: subject }
    ];
    const res = await sendWebhook(settings, {
        from, to, subject, parsedText,
        headers: JSON.stringify(headers),
        raw: [`From: ${from}`, `To: ${to}`, `Subject: ${subject}`, "", parsedText].join("\r\n")
    });
    if (!res.success) {
        return c.text(res.message || "send webhook error", 400);
    }
    return c.json({ success: true });
}

export default {
    getWebhookSettings,
    saveWebhookSettings,
    testWebhookSettings,
}
