import { Context } from "hono";

import { sendMailToTelegram } from "../telegram_api";
import { Bindings, HonoCustomType } from "../types";
import { auto_reply } from "./auto_reply";
import { trigerWebhook } from "../mails_api/webhook_settings";


async function email(message: ForwardableEmailMessage, env: Bindings, ctx: ExecutionContext) {
    if (env.BLACK_LIST && env.BLACK_LIST.split(",").some(word => message.from.includes(word))) {
        message.setReject("Missing from address");
        console.log("Rejected inbound message by block list");
        return;
    }
    const rawEmail = await new Response(message.raw).text();
    const message_id = message.headers.get("Message-ID");
    // save email
    const { success } = await env.DB.prepare(
        `INSERT INTO raw_mails (source, address, raw, message_id) VALUES (?, ?, ?, ?)`
    ).bind(
        message.from, message.to, rawEmail, message_id
    ).run();
    if (!success) {
        message.setReject("Failed to save message");
        console.error("Failed to store inbound message");
        return;
    }

    // send email to telegram
    try {
        await sendMailToTelegram(
            { env: env } as Context<HonoCustomType>,
            message.to, rawEmail, message_id);
    } catch {
        console.error("Failed to notify Telegram");
    }

    // send webhook
    try {
        await trigerWebhook(
            { env: env } as Context<HonoCustomType>,
            message.to, rawEmail
        );
    } catch {
        console.error("Failed to notify webhook");
    }

    // auto reply email
    await auto_reply(message, env);
}

export { email }
