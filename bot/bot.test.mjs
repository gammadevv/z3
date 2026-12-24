import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
    ApplicationCommandType, ApplicationIntegrationType, ComponentType, InteractionContextType,
    MessageFlags, PermissionFlagsBits, PermissionsBitField,
} from 'discord.js';
import { DISCORD_PROTOCOL, DiscordRequests, readDiscordRequest } from '../src/lib/wayship-discord.ts';
import { accounts } from './accounts.mjs';
import { commands, commandsForInstallTypes, syncZetaCommands } from './commands.mjs';
import { interactions } from './interactions.mjs';
import { scrobbling } from './scrobbling.mjs';
import { voiceModerators } from './voice.mjs';
import { BotError, wayshipClient } from './wayship.mjs';

test('global commands support both installation types when enabled', () => {
    assert.equal(new Set(commands.map(({ name }) => name)).size, commands.length);
    for (const command of commands) {
        const voice = ['join', 'leave', 'givemod'].includes(command.name);
        assert.deepEqual(command.integration_types, voice ? [ApplicationIntegrationType.GuildInstall]
            : [ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall]);
        assert.deepEqual(command.contexts, voice ? [InteractionContextType.Guild] : [
            InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel,
        ]);
    }
    const accountOnly = commandsForInstallTypes({ [ApplicationIntegrationType.UserInstall]: {} });
    assert.equal(accountOnly.length, commands.length - 3);
    assert.ok(accountOnly.every((command) => command.integration_types.join() === String(ApplicationIntegrationType.UserInstall)));
});

test('command sync updates active commands and removes only retired Zeta slash commands', async () => {
    const registered = new Map(commands.map((command) => [command.name, {
        name: command.name, type: ApplicationCommandType.ChatInput,
        equals: (desired) => desired.name !== 'play',
    }]));
    for (const name of ['nowplaying', 'enqueue', 'unrelated']) {
        registered.set(name, { id: name, name, type: ApplicationCommandType.ChatInput });
    }
    registered.set('context-menu', { id: 'keep-me', name: 'nowplaying', type: ApplicationCommandType.Message });
    registered.set('Launch', { id: 'launch', name: 'Launch', type: ApplicationCommandType.PrimaryEntryPoint });
    const updates = [];
    const deletes = [];
    const application = {
        commands: {
            fetch: async () => registered,
            create: async (command) => {
                updates.push(command.name);
                registered.get(command.name).equals = () => true;
            },
            delete: async (id) => { deletes.push(id); registered.delete(id); },
        },
    };

    assert.deepEqual(await syncZetaCommands(application), { total: commands.length, updated: 1, removed: 2 });
    assert.deepEqual(updates, ['play']);
    assert.deepEqual(deletes, ['nowplaying', 'enqueue']);
    assert.ok(registered.has('Launch') && registered.has('context-menu') && registered.has('unrelated') && registered.has('playnext'));
    assert.deepEqual(await syncZetaCommands(application), { total: commands.length, updated: 0, removed: 0 });
});

test('playback commands reject malformed input and run once across duplicate deliveries', () => {
    const now = Date.now();
    const body = { protocol: DISCORD_PROTOCOL, requestId: randomUUID(), expiresAt: now + 1000, action: 'skip' };
    const inbox = new DiscordRequests();
    assert.equal(inbox.accept('zeta-discord-test', body, now), body);
    assert.equal(inbox.accept('zeta-discord-test', body, now), null);
    assert.equal(inbox.accept('zeta-discord-test', body, now + 1100), null);
    assert.equal(readDiscordRequest({ ...body, action: 'toggle' }, now), null);
    assert.equal(readDiscordRequest({ ...body, action: 'play', query: ' '.repeat(10) }, now), null);
    assert.equal(readDiscordRequest({ ...body, action: 'volume', value: 101 }, now), null);
    assert.equal(readDiscordRequest({ ...body, action: 'voice-start', relayId: 'a'.repeat(32) }, now), null);
    assert.equal(readDiscordRequest({ ...body, action: 'voice-start', relayId: 'a'.repeat(32), key: 'b'.repeat(64), room: 'Music' }, now)?.action, 'voice-start');
    assert.equal(readDiscordRequest({ ...body, action: 'pause' }, now)?.action, 'pause');
    assert.equal(readDiscordRequest({ ...body, action: 'unpause' }, now)?.action, 'unpause');
});

const exampleTrack = {
    title: 'Test track', artist: 'Test artist', album: 'Test release', year: '2026',
    coverUrl: 'https://i.ytimg.com/vi/abcd1234567/hqdefault.jpg',
    url: 'https://music.youtube.com/watch?v=abcd1234567', duration: 210,
};

function wayshipMock() {
    const token = 'wsa_wayship-test-app';
    const signals = [];
    const inbox = [];
    const calls = [];
    const desktop = { peer_id: 'zeta-0001', device_name: 'Desktop' };
    const phone = { peer_id: 'zeta-0002', device_name: 'Android', meta: { platform: 'android' } };
    const client = wayshipClient(async (url, options) => {
        assert.equal(options.headers.Authorization, `Bearer ${token}`);
        const { origin, pathname } = new URL(url);
        assert.equal(origin, 'https://wayship.link');
        calls.push(pathname);
        const json = options.body ? JSON.parse(options.body) : {};
        switch (pathname) {
            case '/api/apps/me':
                return Response.json({ app: 'zeta', handle: 'tester', account_id: '1', conn_id: 3, scopes: ['peers', 'profile'] });
            case '/api/peers/announce':
                assert.equal(json.meta.platform, 'discord');
                return Response.json({ peers: [desktop, phone, { peer_id: json.peer_id, device_name: 'Discord' }] });
            case '/api/peers/signal': {
                const command = readDiscordRequest(json.payload);
                assert.ok(command);
                signals.push({ target: json.to_peer, command: command.action,
                    ...(command.query ? { query: command.query } : {}) });
                const reply = {
                    kind: 'signal', signal_kind: 'data', to_peer: json.from_peer, from_peer: json.to_peer,
                    payload: {
                        protocol: DISCORD_PROTOCOL, requestId: command.requestId, ok: true,
                        track: exampleTrack,
                        album: { title: 'Test release', artist: 'Test artist', year: '2026',
                            coverUrl: exampleTrack.coverUrl, trackCount: 7, tracks: [exampleTrack] },
                        lyrics: 'Test line',
                        playback: {
                            // Desktop is a remote client showing the phone's playback.
                            phase: 'playing', controllable: json.to_peer === phone.peer_id, queue: [],
                            voiceAvailable: json.to_peer === phone.peer_id, track: exampleTrack,
                        },
                    },
                };
                inbox.push({ ...reply, from_peer: 'zeta-wrong-device', payload: { ...reply.payload, ok: false } });
                inbox.push(reply, reply);
                return Response.json({ ok: true });
            }
            case '/api/peers/poll':
                return Response.json({ events: inbox.splice(0) });
            case '/api/peers/leave':
                return Response.json({ ok: true });
            default:
                throw new Error(`Unexpected endpoint ${pathname}`);
        }
    });
    return { client, calls, signals, token, desktop, phone };
}

test('Wayship verifies the token, chooses the playback host, and only sends one transport command', async () => {
    const { client, token, desktop, phone, signals, calls } = wayshipMock();
    assert.equal((await client.verify(token)).handle, 'tester');
    await client.run(token, { action: 'skip' });
    assert.deepEqual(signals.filter(({ command }) => command === 'skip'), [{ target: phone.peer_id, command: 'skip' }]);
    await assert.rejects(client.run(token, { action: 'pause' }, desktop.device_name), /following another player/);
    assert.equal(signals.filter(({ command }) => command === 'pause').length, 0);
    assert.equal(calls.at(-1), '/api/peers/leave');
});

test('delegated Wayship playback requires the exact voice peer and rechecks access after finding it', async () => {
    const { client, token, phone, signals } = wayshipMock();
    await assert.rejects(client.run(token, { action: 'skip' }, phone.device_name, () => {}), /voice player is offline/);
    assert.deepEqual(signals, []);
    await assert.rejects(client.run(token, { action: 'skip' }, phone.peer_id, () => {
        if (signals.length) throw new BotError('Your Zeta voice session access has ended.');
    }), /access has ended/);
    assert.deepEqual(signals, [{ target: phone.peer_id, command: 'status' }]);
});

test('Wayship lists Android separately and targets it explicitly for playback', async () => {
    const { client, token, phone, signals } = wayshipMock();
    const devices = await client.devices(token);
    const android = devices.find(({ id }) => id === phone.peer_id);
    assert.equal(android.platform, 'android');
    assert.equal(android.playback.controllable, true);
    await client.run(token, { action: 'pause' }, 'Android');
    assert.deepEqual(signals.filter(({ command }) => command === 'pause'), [{ target: phone.peer_id, command: 'pause' }]);
});

test('Discord track searches and lyrics send the original query only to the Zeta playback host', async () => {
    const { client, token, phone, signals } = wayshipMock();
    const handle = interactions({ accounts: { get: () => ({ wayship: { token } }) }, wayship: client });
    for (const [name, action, position] of [
        ['play', 'play'], ['playnext', 'playnext'], ['queue', 'playnext', 'next'], ['queue', 'enqueue'], ['lyrics', 'lyrics'], ['album', 'album'],
    ]) {
        const replies = [];
        await handle({
            isButton: () => false,
            isModalSubmit: () => false,
            isChatInputCommand: () => true,
            inGuild: () => false,
            commandName: name,
            user: { id: '100' },
            options: { getString: (option) => ({ song: 'Test search', position })[option] ?? null,
                getInteger: () => null, getBoolean: () => null },
            deferReply: async () => {},
            editReply: async ({ embeds }) => replies.push(embeds[0].toJSON()),
        });
        assert.equal(replies.length, 1);
        assert.equal(replies[0].color, 0x8c79e8);
        if (name !== 'lyrics') {
            assert.equal(replies[0].thumbnail.url, exampleTrack.coverUrl);
            assert.match(replies[0].description, /Test track/);
        }
        if (name === 'album') {
            assert.equal(replies[0].title, 'Test release');
            assert.match(replies[0].description, /2026 · 7 tracks/);
        }
        assert.deepEqual(signals.at(-1), { target: phone.peer_id, command: action, query: 'Test search' });
    }
});

test('username links and Wayship credentials are stored per Discord account', (context) => {
    const directory = mkdtempSync(join(tmpdir(), 'zeta-bot-'));
    context.after(() => rmSync(directory, { recursive: true, force: true }));
    const store = accounts(directory);
    store.set('10', 'listenbrainz', 'test listener');
    store.set('10', 'wayship', { token: 'private' });
    store.set('11', 'lastfm', 'another-listener');
    const reloaded = accounts(directory);
    assert.deepEqual(reloaded.get('11'), { lastfm: 'another-listener' });
    assert.deepEqual(reloaded.get('10'), { listenbrainz: 'test listener', wayship: { token: 'private' } });
    reloaded.set('10', 'wayship', null);
    assert.deepEqual(accounts(directory).get('10'), { listenbrainz: 'test listener' });
    if (process.platform !== 'win32') assert.equal(statSync(join(directory, 'accounts.json')).mode & 0o777, 0o600);
});

test('public ListenBrainz lookups work without credentials and distinguish live and recent tracks', async () => {
    const client = scrobbling(async (url, { headers }) => {
        const target = new URL(url);
        assert.equal(target.host, 'api.listenbrainz.org');
        assert.equal(new Headers(headers).has('authorization'), false);
        const playing = target.pathname.endsWith('/playing-now');
        return Response.json({ payload: { listens: [
            { track_metadata: { track_name: playing ? 'Active' : 'Past', artist_name: 'Artist' },
                ...(playing ? {} : { listened_at: 400 }) },
        ] } });
    });
    const [active, previous] = await client.recent('test-user', 2, true);
    assert.deepEqual(active, { title: 'Active', artist: 'Artist', time: 0, playing: true });
    assert.deepEqual(previous, { title: 'Past', artist: 'Artist', time: 400, playing: false });
});

test('Discord commands expose only ListenBrainz and Wayship and omit the retired aliases', () => {
    assert.doesNotMatch(JSON.stringify(commands), /last\.?fm/i);
    for (const name of ['nowplaying', 'enqueue']) {
        assert.ok(!commands.some((command) => command.name === name));
    }
    assert.ok(commands.find((command) => command.name === 'playnext').options.find(({ name }) => name === 'song').required);
    const unlink = commands.find((command) => command.name === 'unlink').options[0];
    assert.deepEqual(unlink.choices.map(({ value }) => value), ['listenbrainz', 'wayship']);
});

test('Discord can view and add to the queue through one command', async () => {
    const requests = [];
    const handle = interactions({
        accounts: { get: () => ({ wayship: { token: 'test-token' }, defaultDevice: { id: 'phone-01', name: 'Phone' } }) },
        wayship: {
            run: async (token, command, device) => {
                assert.equal(token, 'test-token');
                requests.push([command, device]);
                return { name: 'Phone', result: { track: exampleTrack, playback: {
                    track: { ...exampleTrack, title: 'Currently loaded' }, queue: [exampleTrack],
                } } };
            },
        },
    });
    async function issue(args = {}) {
        let response;
        await handle({
            isButton: () => false, isModalSubmit: () => false, isChatInputCommand: () => true, inGuild: () => false,
            commandName: 'queue', user: { id: '100' },
            options: { getString: (key) => args[key] ?? null, getBoolean: () => null },
            async deferReply() { this.deferred = true; },
            async editReply({ embeds }) { response = embeds[0].toJSON(); },
        });
        return response;
    }
    const queue = await issue();
    assert.match(queue.description, /Current track.*Currently loaded[\s\S]*1\. Test track/);
    assert.equal((await issue({ song: ' Test track ' })).title, 'Added to queue');
    assert.equal((await issue({ song: 'Up next', position: 'next', device: 'Desktop' })).title, 'Playing next');
    assert.match((await issue({ position: 'next' })).description, /Enter a song/);
    assert.deepEqual(requests, [
        [{ action: 'status' }, 'phone-01'],
        [{ action: 'enqueue', query: 'Test track' }, 'phone-01'],
        [{ action: 'playnext', query: 'Up next' }, 'Desktop'],
    ]);
});

test('Discord /playing uses the invoking user and falls back to their recent scrobble', async () => {
    const calls = [];
    const handle = interactions({
        accounts: { get: (id) => {
            assert.equal(id, '100');
            return { lastfm: 'old-account', listenbrainz: 'my-account', wayship: { token: 'my-app-token' }, defaultDevice: { id: 'offline-pc' } };
        } },
        scrobbling: { recent: async (username) => {
            calls.push('listenbrainz');
            assert.equal(username, 'my-account');
            return [{ title: 'My last track', artist: 'An artist', time: 123, playing: false }];
        } },
        wayship: { run: async (token, _command, device) => {
            calls.push('zeta');
            assert.equal(token, 'my-app-token');
            assert.equal(device, 'offline-pc');
            throw new Error('Player offline');
        } },
    });

    const replies = [];
    await handle({
        isButton: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => true,
        inGuild: () => false,
        user: { id: '100' },
        commandName: 'playing',
        options: { getString: () => null, getBoolean: () => null },
        deferReply: async ({ flags }) => assert.equal(flags, undefined),
        editReply: async (reply) => { replies.push(reply); },
    });
    const embed = replies[0].embeds[0].toJSON();
    assert.equal(embed.title, 'Last played');
    assert.match(embed.description, /My last track.*ListenBrainz/s);
    assert.deepEqual(calls, ['zeta', 'listenbrainz']);
});

test('Discord /playing prefers a paused Zeta track, with ListenBrainz as an explicit choice or idle fallback', async () => {
    const calls = [];
    const track = { title: 'On my device', artist: 'Test artist', coverUrl: 'https://example.com/zeta-cover.png' };
    let playback = { track, phase: 'paused', position: 32, duration: 180 };
    const handle = interactions({
        accounts: { get: () => ({ wayship: { token: 'test-token' }, listenbrainz: 'my-account' }) },
        wayship: { run: async (token, command) => {
            calls.push('zeta');
            assert.equal(token, 'test-token');
            assert.deepEqual(command, { action: 'status' });
            return { name: 'Desktop', result: { playback } };
        } },
        scrobbling: { recent: async (username, count, includeLive) => {
            calls.push('listenbrainz');
            assert.deepEqual([username, count, includeLive], ['my-account', 1, true]);
            return [{ title: 'Other player', artist: 'Another artist', playing: true }];
        } },
    });

    async function issue(source = null) {
        let reply;
        calls.length = 0;
        await handle({
            isButton: () => false, isModalSubmit: () => false, isChatInputCommand: () => true, inGuild: () => false,
            commandName: 'playing', user: { id: '100' },
            options: { getString: (key) => key === 'source' ? source : null, getBoolean: () => null },
            deferReply: async () => {},
            editReply: async ({ embeds }) => { reply = embeds[0].toJSON(); },
        });
        return reply;
    }

    const paused = await issue();
    assert.equal(paused.title, 'Paused');
    assert.match(paused.description, /On my device.*Zeta · Desktop · 0:32 \/ 3:00/s);
    assert.equal(paused.thumbnail.url, track.coverUrl);
    assert.deepEqual(calls, ['zeta']);

    assert.match((await issue('listenbrainz')).description, /Other player.*ListenBrainz/s);
    assert.deepEqual(calls, ['listenbrainz']);

    playback = { track: null, phase: 'idle' };
    assert.match((await issue()).description, /Other player.*ListenBrainz/s);
    assert.deepEqual(calls, ['zeta', 'listenbrainz']);

    assert.equal((await issue('zeta')).title, 'Nothing playing');
    assert.deepEqual(calls, ['zeta']);
});

test('voice hosts can grant and revoke playback on one device for a guest without a Wayship account', async () => {
    const { client, token, phone, signals } = wayshipMock();
    const host = { id: 'host', username: 'Host' }, guest = { id: 'guest', username: 'Guest' };
    const room = 'music', states = new Map([[host.id, { channelId: room }], [guest.id, { channelId: room }]]);
    const guild = { id: 'server', voiceStates: { cache: states } };
    const newSession = () => ({ guildId: guild.id, owner: host.id, channelId: room, deviceId: phone.peer_id, moderators: new Set() });
    let session = newSession();
    const voice = voiceModerators(() => session);
    const handle = interactions({
        accounts: { get: (id) => id === host.id ? { wayship: { token } } : {} },
        wayship: client,
        voice: { ...voice, deviceFor: () => null },
    });
    async function issue(commandName, user, args = {}, atGuild = guild) {
        let reply;
        await handle({
            isButton: () => false, isModalSubmit: () => false, isChatInputCommand: () => true, inGuild: () => true,
            appPermissions: new PermissionsBitField(PermissionFlagsBits.EmbedLinks),
            commandName, user, guild: atGuild, guildId: atGuild.id,
            options: { getString: (key) => args[key] ?? null, getBoolean: (key) => args[key] ?? null,
                getInteger: () => null, getUser: () => args.user },
            async deferReply() { this.deferred = true; },
            async editReply({ embeds }) { reply = embeds[0].toJSON(); },
        });
        assert.ok(!JSON.stringify(reply).includes(token));
        return reply;
    }

    assert.match((await issue('play', guest, { song: 'Test track' })).description, /Connect your Wayship/);
    assert.match((await issue('givemod', guest, { user: host })).description, /Only the Zeta voice host/);
    states.set(guest.id, { channelId: 'other-room' });
    assert.match((await issue('givemod', host, { user: guest })).description, /must be in your voice channel/);
    states.set(guest.id, { channelId: room });
    assert.equal((await issue('givemod', host, { user: guest })).title, 'Session mod added');
    assert.equal((await issue('play', guest, { song: 'Test track' })).title, 'Playing on Zeta');
    assert.equal((await issue('queue', guest, { song: 'Test track', position: 'next' })).title, 'Playing next');
    assert.equal((await issue('playnext', guest, { song: 'Test track' })).title, 'Playing next');
    assert.match((await issue('playing', guest)).description, /Test track.*Zeta · Android/s);
    assert.match((await issue('skip', guest, { device: 'Desktop' })).description, /Leave the device option blank/);
    assert.match((await issue('devices', guest)).description, /Connect your Wayship/);
    assert.match((await issue('skip', guest, {}, { ...guild, id: 'other-server' })).description, /Connect your Wayship/);
    assert.ok(signals.every(({ target }) => target === phone.peer_id));

    assert.equal((await issue('givemod', host, { user: guest, remove: true })).title, 'Session mod removed');
    assert.match((await issue('skip', guest)).description, /Connect your Wayship/);
    await issue('givemod', host, { user: guest });
    voice.memberMoved({ guild, id: guest.id, channelId: null });
    assert.match((await issue('skip', guest)).description, /Connect your Wayship/);
    await issue('givemod', host, { user: guest });
    session = newSession();
    assert.match((await issue('skip', guest)).description, /Connect your Wayship/);
});

test('guild replies respect installation, channel permissions, and privacy', async () => {
    const { SendMessages, SendMessagesInThreads, EmbedLinks, UseExternalApps } = PermissionFlagsBits;
    const handle = interactions({ accounts: { get: () => ({}) } });

    async function run({ installed = false, perms = [], external = false, share = null, name = 'help', isThread = false }) {
        const replies = [];
        let flags;
        await handle({
            isButton: () => false,
            isModalSubmit: () => false,
            isChatInputCommand: () => true,
            inGuild: () => true,
            guildId: 'server',
            channel: { isThread: () => isThread },
            authorizingIntegrationOwners: { guildId: installed ? 'server' : null },
            appPermissions: new PermissionsBitField(perms),
            memberPermissions: new PermissionsBitField(external ? [UseExternalApps] : []),
            user: { id: '100' },
            commandName: name,
            options: { getString: () => null, getBoolean: () => share },
            deferReply: async (reply) => { flags = reply.flags; },
            editReply: async (reply) => { replies.push(reply); },
        });
        return { ...replies[0], flags };
    }

    const guild = { installed: true, perms: [SendMessages, EmbedLinks] };
    const publicEmbed = await run(guild);
    assert.equal(publicEmbed.flags, undefined);
    assert.equal(publicEmbed.embeds[0].toJSON().title, 'Zeta for Discord');
    assert.equal((await run({ ...guild, name: 'profile' })).flags, MessageFlags.Ephemeral);
    assert.equal((await run({ ...guild, share: false })).flags, MessageFlags.Ephemeral);
    assert.equal((await run({ ...guild, isThread: true })).flags, MessageFlags.Ephemeral);
    assert.equal((await run({ ...guild, isThread: true, perms: [SendMessagesInThreads, EmbedLinks] })).flags, undefined);
    const plain = await run({ installed: true, perms: [SendMessages] });
    assert.match(plain.content, /Zeta for Discord/);
    assert.equal(plain.embeds, undefined);
    assert.equal((await run({ external: true, perms: [EmbedLinks] })).flags, undefined);
    assert.equal((await run({ perms: [EmbedLinks] })).flags, MessageFlags.Ephemeral);
});

test('a slash command is acknowledged before it loads account state', async () => {
    const calls = [];
    const handle = interactions({ accounts: { get: () => { calls.push('account'); return {}; } } });
    await handle({
        isButton: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => true,
        inGuild: () => false,
        user: { id: '101' },
        commandName: 'wayship',
        options: { getBoolean: () => null },
        deferReply: async () => { calls.push('acknowledged'); },
        editReply: async ({ embeds }) => {
            assert.equal(embeds[0].toJSON().title, 'Connect to Wayship');
            calls.push('reply');
        },
    });
    assert.deepEqual(calls, ['acknowledged', 'account', 'reply']);
});

test('Wayship link modal keeps the credential out of the response and saves it for the submitting account', async () => {
    const token = 'wsa_single_purpose_test';
    const handle = interactions({
        accounts: { set: (id, service, connection) => {
            assert.equal(id, '101');
            assert.equal(service, 'wayship');
            assert.equal(connection.token, token);
        } },
        wayship: { verify: async (submitted) => {
            assert.equal(submitted, token);
            return { token, handle: 'listener' };
        } },
    });

    await handle({
        isButton: () => true,
        customId: 'zeta:wayship:open',
        showModal: async (modal) => assert.equal(modal.toJSON().components[0].type, ComponentType.Label),
    });
    await handle({
        isButton: () => false,
        isModalSubmit: () => true,
        inGuild: () => false,
        customId: 'zeta:wayship:connect',
        user: { id: '101' },
        fields: { getTextInputValue: () => token },
        deferReply: async ({ flags }) => assert.equal(flags, undefined),
        editReply: async ({ embeds }) => {
            assert.equal(embeds[0].toJSON().title, 'Connected to Wayship');
            assert.ok(!JSON.stringify(embeds).includes(token));
        },
    });
});

test('a saved default routes transport and now-playing cards while explicit and voice targets take precedence', async (context) => {
    const directory = mkdtempSync(join(tmpdir(), 'zeta-default-device-'));
    context.after(() => rmSync(directory, { recursive: true, force: true }));
    const store = accounts(directory);
    store.set('100', 'wayship', { token: 'test-token' });

    const requests = [];
    let voiceDevice;
    const handle = interactions({
        accounts: store,
        scrobbling: {},
        voice: { deviceFor: () => voiceDevice },
        wayship: {
            devices: async () => [{ id: 'phone-01', name: 'Phone' }],
            run: async (token, { action }, id) => {
                assert.equal(token, 'test-token');
                requests.push([action, id]);
                return { name: 'Private device name', result: { playback: {
                    phase: 'playing', position: 61, duration: 123,
                    track: { title: 'A track', artist: 'An artist', coverUrl: 'https://example.com/cover.png' },
                } } };
            },
        },
    });
    async function issue(commandName, args = {}) {
        let response;
        await handle({
            isButton: () => false,
            isModalSubmit: () => false,
            isChatInputCommand: () => true,
            inGuild: () => false,
            commandName,
            user: { id: '100' },
            options: { getString: (key) => args[key] ?? null, getInteger: () => null, getBoolean: (key) => args[key] ?? null },
            deferReply: async () => {},
            editReply: async ({ embeds }) => { response = embeds[0].toJSON(); },
        });
        return response;
    }

    assert.equal((await issue('defaultdevice', { device: 'Phone' })).title, 'Default device saved');
    assert.equal(accounts(directory).get('100').defaultDevice.id, 'phone-01');
    const card = await issue('playing');
    assert.deepEqual(requests.pop(), ['status', 'phone-01']);
    assert.equal(card.color, 0x8c79e8);
    assert.equal(card.thumbnail.url, 'https://example.com/cover.png');
    assert.equal(card.image, undefined);
    assert.match(card.description, /Zeta · Private device name · 1:01 \/ 2:03/);
    assert.doesNotMatch(card.description, /[━─]/);
    voiceDevice = 'voice-pc';
    await issue('pause', { device: 'explicit-pc' });
    assert.deepEqual(requests.pop(), ['pause', 'explicit-pc']);
    await issue('pause');
    assert.deepEqual(requests.pop(), ['pause', 'voice-pc']);
    voiceDevice = undefined;
    await issue('defaultdevice', { clear: true });
    await issue('pause');
    assert.deepEqual(requests.pop(), ['pause', undefined]);
});
