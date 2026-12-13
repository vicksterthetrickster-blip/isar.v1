// api/status.js — Isar's first server function.
//
// Everything in the api/ folder runs ON VERCEL'S SERVERS, not in the browser. That's the
// whole point: bank providers and price services need SECRET keys, and anything in the app
// can be read by anyone. Secrets live only here, as environment variables set in
// Vercel → Settings → Environment Variables. They are never written in code.
//
// This endpoint is the health check: open https://<your-app>/api/status in a browser and it
// reports that the server runs, where it runs and whether your sign-in reaches it. Only the
// OWNER also sees which provider keys are configured (true/false only — never the keys
// themselves); for anyone else that list would be a map of what to attack.
//
// The env var names the bank/price functions look for:
//   ENABLE_BANKING_APP_ID, ENABLE_BANKING_PRIVATE_KEY   (imagin, CaixaBank — EU/UK)
//   BANKSYNC_API_KEY                                     (CommBank, Revolut AU — owner only)
//   ISAR_OWNER_USER_ID                                   (the one Isar user id allowed to use BankSync and SnapTrade)
//   SNAPTRADE_CLIENT_ID, SNAPTRADE_CONSUMER_KEY          (CommSec, through SnapTrade Personal — owner only)
//   ISAR_STATE_SECRET                                    (signs the bank "state" ticket)
//   ISAR_APP_URL                                         (the app's address banks send people back to)
//   PRICE_API_KEY                                        (share and ETF prices)
//   CRON_SECRET                                          (lets only Vercel's scheduler run api/cron-daily.js)
//   plus the Supabase service-role key that delete-account.js and _service-role.js read

import { findUser, isOwner } from './_server.js';

export default async function handler(request, response) {
    const report = {
        ok: true,
        server: 'isar',
        time: new Date().toISOString(),
        region: process.env.VERCEL_REGION || 'unknown',   // should say fra1 (Frankfurt), near the database
        signedIn: false
    };

    // If the app sent the person's sign-in pass, ask Supabase who it belongs to.
    // An invalid or missing pass isn't an error here: the page just reports signedIn: false.
    try {
        const user = await findUser(request);
        if (user) {
            report.signedIn = true;
            report.email = user.email;
            report.userId = user.id;          // your own id, shown only to you
            report.isOwner = isOwner(user);
            if (report.isOwner) {
                report.providers = {
                    enableBanking: !!(process.env.ENABLE_BANKING_APP_ID && process.env.ENABLE_BANKING_PRIVATE_KEY),
                    banksync: !!process.env.BANKSYNC_API_KEY,
                    snaptrade: !!(process.env.SNAPTRADE_CLIENT_ID && process.env.SNAPTRADE_CONSUMER_KEY),
                    ownerSet: true,
                    stateSecret: !!process.env.ISAR_STATE_SECRET,
                    appUrl: !!process.env.ISAR_APP_URL,
                    prices: !!process.env.PRICE_API_KEY,
                    cronSecret: String(process.env.CRON_SECRET || '').length >= 32     // the daily job runs only with one this long
                };
            }
        }
    } catch (e) {
        report.signInCheck = 'unavailable';  // Supabase unreachable: report stays signedIn: false
    }

    response.setHeader('Cache-Control', 'no-store');
    response.status(200).json(report);
}
