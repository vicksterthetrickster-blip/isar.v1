// support.js — the pages behind Support on the Account screen: Help, Privacy & terms, About.
// They open in the shared second-level screen (openInfoScreen in profile.js).

const HELP_TOPICS = [
    ['Can Isar move my money?', 'No. Isar can only ever read balances, never move them. It can\'t spend, transfer or withdraw anything, and it holds no money for you. Bank connections are read-only as well.'],
    ['How do I add a bank?', 'Open the Add tab (the + icon) and search for your bank, broker or crypto exchange. Banks marked Connect update by themselves after you approve read-only access on the bank\'s own website. Anything else you add by hand: enter its balance and currency, and update it when you like.'],
    ['How do I update a balance?', 'Tap the account on the Accounts tab, then tap Update balance. Each update is saved to that account\'s history. Investment accounts with holdings work out their own balance, so you update the holdings instead.'],
    ['Why is my graph empty?', 'Your graph builds up one day at a time, so it needs at least two days of balances to draw a line.'],
    ['Why can\'t I see my transactions?', 'Transactions come from banks you\'ve connected. For accounts you added by hand, the Transactions list shows the balance updates you\'ve entered instead.'],
    ['How up to date are exchange rates?', 'Isar uses the European Central Bank\'s reference rates, which are published once each working day. It checks for new rates when it opens and every 5 minutes.'],
    ['How does the Leak Finder work?', 'It adds up the hidden exchange cost of your foreign transactions over the period you pick. Tap it to change the period, see the graph and check each transaction.'],
    ['What is the hidden exchange cost?', 'When you spend in another currency, a bank can say there\'s no fee but give you a worse exchange rate. Isar compares what you were charged with the real rate that day, so you can see what it actually cost. It\'s an estimate, because rates move during the day.'],
    ['Why is growth different from my balance change?', 'Growth only compares accounts that existed at both the start and end of the period, so adding a new bank never counts as growth.'],
    ['Where is my data saved?', 'To your Isar account, so it\'s there on every device you sign in on. A copy is kept on this device too, so the app opens instantly and works offline. Removing the app from your home screen no longer loses anything: sign in again and it comes back. With the app lock on, that copy is encrypted and Isar needs the internet to open.'],
    ['How do I lock Isar?', 'Account, then Security. Choose a PIN, add Face ID or Touch ID, and pick when Isar locks by itself and when it signs you out. Five wrong PINs in a row and only your password helps.'],
    ['What if I forget my PIN?', 'On the lock screen, tap Forgot PIN, enter your Isar password and choose a new one. If your password was changed in the last 24 hours, you have to wait until a day has passed, so someone holding your phone can\'t use a password reset to get in.']
];

function openHelp() {
    openInfoScreen('Help & support',
        '<div class="settings-group">' + HELP_TOPICS.map(topic =>
            '<details class="faq"><summary>' + escapeHTML(topic[0]) + '</summary><p>' + escapeHTML(topic[1]) + '</p></details>'
        ).join('') + '</div>' +
        '<p class="info-note">Isar is an early prototype, so there\'s no support team yet.</p>');
}

function infoSectionHTML(title, text) {
    return '<div><div class="section-label">' + title + '</div><p class="info-text">' + text + '</p></div>';
}

// IMPORTANT: this page must always match what the app actually does. Re-read it after any
// change that moves data somewhere new, or it becomes a false statement to the people using it.
function openPrivacy() {
    openInfoScreen('Privacy & terms',
        '<p class="info-note">Plain-English summary for this early version. It isn\'t a final legal document.</p>' +
        infoSectionHTML('Isar never holds or moves money', 'Isar is a read-only tracker. It can show you balances, never spend, transfer or withdraw. It holds no money for you and has no way to move any. Bank connections are read-only too: Isar never sees your bank password.') +
        infoSectionHTML('What Isar saves', 'Your name, email, accounts, balances, history and settings, and for connected banks their transactions too. They\'re saved to your Isar account so they\'re on every device you sign in on, and a copy is kept on this device so the app opens instantly and works offline.') +
        infoSectionHTML('Connected banks', 'When you connect a bank, Isar\'s server keeps a record of that connection in your Isar account: the bank\'s name and country, the connection\'s reference and expiry date, and each account\'s name, currency, the provider\'s id for it and, if the bank gives one, its IBAN. Balances and transactions are fetched from the provider when the app updates, and saved with the rest of your data in your Isar account. ' +
            'Once a day, even when the app is closed, Isar\'s server also reads each connected account\'s balance and saves that day\'s balances, so your graph has a point for every day. Each daily record holds only the balances and their totals per currency: no account names or account numbers. Only you can read them, and only Isar\'s server can write them.') +
        infoSectionHTML('Where it\'s saved', 'With Supabase, on servers in Europe. Each person can only ever read their own data.') +
        infoSectionHTML('Passwords', 'Supabase checks your password. Isar never sees it and never saves it.') +
        infoSectionHTML('App lock', 'If you turn it on, Isar saves a salted, one-way hash of your PIN (never the PIN itself), the public half of each passkey, when you last used the app, and which sign-ins are unlocked. Your face and fingerprint never leave your device. Your PIN is checked on Isar\'s server and never saved on your device. The copy of your data on this device is then encrypted; your name, email, the currencies you use and bank logos on this device are not. No lock can stop everything: keep your password and your phone\'s passcode to yourself.') +
        infoSectionHTML('Who Isar connects to', 'Supabase, for sign-in and saving your data. Frankfurter, for European Central Bank exchange rates: it receives the currency codes of your accounts, such as EUR or GBP, to send their rate history, never amounts or account names. CoinGecko, for crypto prices. Logo.dev, for bank logos: it receives the bank\'s website address, never your balances. Vercel, which hosts the app and Isar\'s server.') +
        infoSectionHTML('Bank connection providers', 'Isar doesn\'t talk to banks directly. A provider does, only after you approve it on your bank\'s own website, and only with read-only access. ' +
            'Enable Banking connects European banks. Isar\'s server tells it which bank you picked and, while you\'re using the app, passes on your device\'s internet address, browser type and language (banks ask for these); the once-a-day balance read sends none of these. It sends back your accounts, balances and transactions. ' +
            'BankSync connects Australian banks and sends back accounts, balances and transactions. SnapTrade connects brokers and crypto exchanges and sends back accounts, balances and holdings. Today these two are only switched on for Isar\'s owner, for testing. ' +
            'Each provider also handles your data under its own privacy policy.') +
        infoSectionHTML('Not financial advice', 'Figures are for tracking only and may be wrong. Exchange rates are daily reference rates, not the rates your bank gives you. Nothing in Isar is a recommendation to buy, sell or do anything with your money.') +
        infoSectionHTML('Your data, your choice', 'Account, then Data & privacy: "Download my data" saves a copy of everything Isar keeps for you as a JSON file. "Clear saved data" deletes your accounts, history and settings from your Isar account, on every device, and keeps your sign-in; your bank connections and the daily balances Isar\'s server records for them stay until you delete your account. "Delete my account" deletes your sign-in and all your data, including your bank connections and the daily balances, for good; Isar also asks European banks (through Enable Banking) to close their read-only access, which most do straight away. Signing out removes the copy from this device.'));
}

function openAbout() {
    const rows = [
        ['Version', APP_VERSION],
        ['Exchange rates', 'European Central Bank, via Frankfurter'],
        ['Currencies', String(CURRENCIES.length)],
        ['Banks and platforms', String(topBanks.length)],
        ['Isar server', '<span id="about-server">Checking…</span>']
    ];
    checkServerStatus();
    openInfoScreen('About Isar',
        '<div class="info-hero"><img src="icons/icon-192.png" alt=""><strong>Isar</strong><span>One net worth. Every bank, every currency.</span></div>' +
        infoSectionHTML('Read-only, always', 'Isar shows you what you have. It holds no money, and it can never spend, transfer or withdraw any. Bank connections are read-only too.') +
        '<div class="settings-group">' + rows.map(row =>
            '<div class="settings-row" style="cursor: default;"><span class="row-label">' + row[0] + '</span><span class="row-value" style="text-align: right;">' + (row[0] === 'Isar server' ? row[1] : escapeHTML(row[1])) + '</span></div>'
        ).join('') + '</div>' +
        '<p class="info-note"><a href="https://logo.dev" target="_blank" rel="noopener">Logos provided by Logo.dev</a></p>');
}

// Asks the server (api/status.js) whether it's up. "Not deployed yet" is normal until the
// api folder has been pushed, and always shows when the app runs from a local file.
async function checkServerStatus() {
    const el = () => document.getElementById('about-server');
    try {
        const reply = await fetch('/api/status', { cache: 'no-store' });
        const status = await reply.json();
        if (!status.ok) throw new Error('bad reply');
        if (el()) el().innerText = 'Online · ' + status.region;
    } catch (e) {
        if (el()) el().innerText = 'Not deployed yet';
    }
}
