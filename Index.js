const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    downloadMediaMessage
} = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const fs = require('fs');

let antilink = {}; // stores groups with antilink on
let welcome = {}; // stores groups with welcome on

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('session');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'warn' }),
        printQRInTerminal: true
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, qr, lastDisconnect } = update;
        if (qr) {
            console.log('Scan QR with WhatsApp > Linked Devices');
            qrcode.generate(qr, { small: true });
        }
        if (connection === 'open') console.log('✅ All-in-One Bot Connected!');
        if (connection === 'close') {
            if (lastDisconnect.error?.output?.statusCode!== DisconnectReason.loggedOut) startBot();
        }
    });

    // Welcome new members
    sock.ev.on('group-participants.update', async (update) => {
        const { id, participants, action } = update;
        if (welcome[id] && action === 'add') {
            for (let user of participants) {
                await sock.sendMessage(id, {
                    text: `👋 Welcome @${user.split('@')[0]} to the group!`,
                    mentions: [user]
                });
            }
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        const m = messages[0];
        if (!m.message || m.key.fromMe) return;

        const chatId = m.key.remoteJid;
        const isGroup = chatId.endsWith('@g.us');
        const sender = m.key.participant || m.key.remoteJid;
        const text = (m.message.conversation || m.message.extendedTextMessage?.text || '').trim();
        const lowerText = text.toLowerCase();
        const mentioned = m.message.extendedTextMessage?.contextInfo?.mentionedJid || [];
        const repliedUser = m.message.extendedTextMessage?.contextInfo?.participant;
        const getTarget = () => mentioned[0] || repliedUser;

        let isSenderAdmin = false, isBotAdmin = false, metadata;
        if(isGroup) {
            metadata = await sock.groupMetadata(chatId);
            const adminList = metadata.participants.filter(p => p.admin).map(p => p.id);
            isSenderAdmin = adminList.includes(sender);
            isBotAdmin = adminList.includes(sock.user.id);
        }

        // ANTI-LINK
        if (isGroup && antilink[chatId] &&!isSenderAdmin) {
            if (text.includes('https://chat.whatsapp.com/')) {
                await sock.sendMessage(chatId, { delete: m.key });
                await sock.groupParticipantsUpdate(chatId, [sender], "remove");
                return sock.sendMessage(chatId, { text: `🚫 @${sender.split('@')[0]} removed for sending group link`, mentions: [sender] });
            }
        }

        // COMMANDS
        if (!lowerText.startsWith('.')) return;

        //.help
        if (lowerText === '.menu' || lowerText === '.help') {
            return sock.sendMessage(chatId, { text: `*🤖 ALL IN ONE BOT MENU*
.getpp @user - Get profile pic
.tagall - Tag everyone
.remove @user - Kick member
.promote @user - Make admin
.demote @user - Remove admin
.sticker - Reply to image to make sticker
.antilink on/off - Block group links
.welcome on/off - Welcome new members
.menu - Show this menu` });
        }

        //.getpp
        if (lowerText.startsWith('.getpp')) {
            let target = getTarget() || sender;
            try {
                let ppUrl = await sock.profilePictureUrl(target, 'image');
                await sock.sendMessage(chatId, { image: { url: ppUrl }, caption: `📸 @${target.split('@')[0]}`, mentions: [target] });
            } catch { await sock.sendMessage(chatId, { text: `❌ PP is private` }); }
        }

        //.tagall
        if (lowerText === '.tagall' && isGroup) {
            if(!isSenderAdmin ||!isBotAdmin) return sock.sendMessage(chatId, {text: "❌ Admins only"});
            const participants = metadata.participants.map(p => p.id);
            let tagText = `📢 *Tagging ${participants.length} Members*\n\n`;
            participants.forEach((p, i) => tagText += `${i+1}. @${p.split('@')[0]}\n`);
            await sock.sendMessage(chatId, { text: tagText, mentions: participants });
        }

        //.remove /.kick
        if ((lowerText.startsWith('.remove') || lowerText.startsWith('.kick')) && isGroup) {
            if(!isSenderAdmin ||!isBotAdmin) return sock.sendMessage(chatId, {text: "❌ Admins only"});
            let target = getTarget();
            if(!target) return sock.sendMessage(chatId, {text: "Usage: `.remove @user`"});
            if(metadata.participants.find(p => p.id === target)?.admin) return sock.sendMessage(chatId, {text: "❌ Can't remove admin"});
            await sock.groupParticipantsUpdate(chatId, [target], "remove");
            await sock.sendMessage(chatId, { text: `✅ @${target.split('@')[0]} kicked`, mentions: [target] });
        }

        //.promote
        if (lowerText.startsWith('.promote') && isGroup) {
            if(!isSenderAdmin ||!isBotAdmin) return sock.sendMessage(chatId, {text: "❌ Admins only"});
            let target = getTarget();
            if(!target) return sock.sendMessage(chatId, {text: "Usage: `.promote @user`"});
            await sock.groupParticipantsUpdate(chatId, [target], "promote");
            await sock.sendMessage(chatId, { text: `👑 @${target.split('@')[0]} promoted`, mentions: [target] });
        }

        //.demote
        if (lowerText.startsWith('.demote') && isGroup) {
            if(!isSenderAdmin ||!isBotAdmin) return sock.sendMessage(chatId, {text: "❌ Admins only"});
            let target = getTarget();
            if(!target) return sock.sendMessage(chatId, {text: "Usage: `.demote @user`"});
            await sock.groupParticipantsUpdate(chatId, [target], "demote");
            await sock.sendMessage(chatId, { text: `⬇️ @${target.split('@')[0]} demoted`, mentions: [target] });
        }

        //.sticker
        if (lowerText === '.sticker' && m.message.imageMessage) {
            const buffer = await downloadMediaMessage(m, 'buffer', {});
            await sock.sendMessage(chatId, { sticker: buffer });
        }

        //.antilink
        if (lowerText.startsWith('.antilink') && isGroup) {
            if(!isSenderAdmin) return sock.sendMessage(chatId, {text: "❌ Admins only"});
            if(lowerText.includes('on')) { antilink[chatId] = true; sock.sendMessage(chatId, {text: "✅ Antilink ON"}) }
            if(lowerText.includes('off')) { antilink[chatId] = false; sock.sendMessage(chatId, {text: "❌ Antilink OFF"}) }
        }

        //.welcome
        if (lowerText.startsWith('.welcome') && isGroup) {
            if(!isSenderAdmin) return sock.sendMessage(chatId, {text: "❌ Admins only"});
            if(lowerText.includes('on')) { welcome[chatId] = true; sock.sendMessage(chatId, {text: "✅ Welcome ON"}) }
            if(lowerText.includes('off')) { welcome[chatId] = false; sock.sendMessage(chatId, {text: "❌ Welcome OFF"}) }
        }
    });
}

startBot();