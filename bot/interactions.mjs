import {
    ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, InteractionContextType,
    LabelBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits, TextInputBuilder, TextInputStyle, escapeMarkdown,
} from 'discord.js';
import { retiredCommands, transport } from './commands.mjs';
import { listenBrainzProfileUrl, periods } from './scrobbling.mjs';
import { BotError, matchDevices, wayshipConnectUrl } from './wayship.mjs';

const CONNECT_BUTTON = 'zeta:wayship:open';
const CONNECT_MODAL = 'zeta:wayship:connect';
const PRIVATE_COMMANDS = new Set(['wayship', 'link', 'unlink', 'profile', 'devices', 'defaultdevice', 'givemod']);
const SESSION_PLAYBACK_COMMANDS = new Set(['playing', 'album', 'lyrics', 'queue', 'playnext', 'play', 'skip', 'previous', 'pause', 'unpause', 'seek', 'volume']);
const ACCENT = 0x8c79e8;
const ERROR = 0xdb6375;
const clean = (input, limit = 150) => escapeMarkdown(String(input ?? '').replace(/\s+/g, ' ').trim().slice(0, limit));
const trackLabel = ({ title, artist }, limit = 150) => [clean(title, limit), clean(artist, limit)].filter(Boolean).join(' by ');
const card = (title, description) => ({ title, description });
const numberList = (items, format) => items.slice(0, 5).map((item, index) => `${index + 1}. ${format(item)}`).join('\n');
const clock = (seconds) => {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

function canEmbed(interaction) {
    return !interaction.inGuild() || interaction.appPermissions?.has(PermissionFlagsBits.EmbedLinks);
}

function secureUrl(value) {
    if (typeof value !== 'string' || value.length > 2000) return undefined;
    const url = URL.parse(value);
    return url?.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
}

function trackCard(title, track, context) {
    const release = [clean(track.album), clean(track.year, 16)].filter(Boolean).join(' · ');
    const url = secureUrl(track.url);
    return {
        ...card(title, [
            `**${trackLabel(track)}**`,
            release,
            context || (track.duration > 0 ? clock(track.duration) : ''),
            url && `[Open track](<${url}>)`,
        ].filter(Boolean).join('\n')),
        thumbnail: track.coverUrl,
    };
}

function replyOptions(interaction, { title, description, color = ACCENT, files, components, thumbnail, image }) {
    const options = { allowedMentions: { parse: [] }, files, components };
    if (canEmbed(interaction)) {
        const embed = new EmbedBuilder().setTitle(title.slice(0, 256)).setColor(color);
        if (description) embed.setDescription(description.slice(0, 4096));
        const cover = secureUrl(thumbnail);
        const artwork = secureUrl(image);
        if (artwork) embed.setImage(artwork);
        else if (cover) embed.setThumbnail(cover);
        return { ...options, embeds: [embed] };
    }
    return { ...options, content: [`**${title}**`, description].filter(Boolean).join('\n').slice(0, 2000),
        flags: MessageFlags.SuppressEmbeds };
}

function visibility(interaction, sensitive, share = null) {
    if (share === false || (sensitive && (interaction.inGuild() || interaction.context === InteractionContextType.PrivateChannel))) {
        return { flags: MessageFlags.Ephemeral };
    }
    if (!interaction.inGuild()) return {};
    const installed = interaction.authorizingIntegrationOwners?.guildId === interaction.guildId;
    const canSend = installed
        ? interaction.appPermissions?.has(interaction.channel?.isThread?.()
            ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages)
        : interaction.memberPermissions?.has(PermissionFlagsBits.UseExternalApps);
    return canSend ? {} : { flags: MessageFlags.Ephemeral };
}

function immediateReply(interaction, response, display) {
    const options = replyOptions(interaction, response);
    const flags = (options.flags ?? 0) | (display.flags ?? 0);
    return { ...options, ...(flags ? { flags } : {}) };
}

function wayshipPrompt(handle) {
    const connected = handle ? `Connected to Wayship as **@${clean(handle)}**.\n\n` : '';
    return {
        ...card('Connect to Wayship', connected + 'Open Wayship and approve a new Discord Bot connection. Sign in with the same account you use in Zeta, then paste the new app token in the form.'),
        components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Open Wayship').setURL(wayshipConnectUrl),
            new ButtonBuilder().setStyle(ButtonStyle.Primary).setLabel('Enter app token').setCustomId(CONNECT_BUTTON),
        )],
    };
}

function tokenModal() {
    const token = new TextInputBuilder().setCustomId('token')
        .setStyle(TextInputStyle.Short).setPlaceholder('wsa_…').setMaxLength(2004).setRequired(true);
    return new ModalBuilder().setCustomId(CONNECT_MODAL).setTitle('Connect to Wayship')
        .addLabelComponents(new LabelBuilder().setLabel('New Wayship app token').setTextInputComponent(token));
}

function playbackLabel({ name, result: { playback } }) {
    if (!playback.track) return card('Nothing playing', `No track is loaded on **${clean(name)}**.`);
    const verb = { playing: 'Now playing', paused: 'Paused', loading: 'Loading' }[playback.phase] ?? 'Current track';
    const time = playback.duration > 0 ? ` · ${clock(playback.position)} / ${clock(playback.duration)}` : '';
    return trackCard(verb, playback.track, `Zeta · ${clean(name)}${time}`);
}

function listeningUsername(profile) {
    if (!profile.listenbrainz) throw new BotError('Use /link to connect your public ListenBrainz username.');
    return profile.listenbrainz;
}

function help() {
    return card('Zeta for Discord', [
        '**Connect** · /wayship, /link, /unlink, /profile, /devices, /defaultdevice',
        '**Listening** · /playing, /recent, /toptracks, /topartists, /album, /lyrics',
        '**Player** · /play, /playnext, /queue, /skip, /previous, /pause, /unpause, /seek, /volume',
        '**Server voice** · /join, /leave, /givemod',
        '',
        'Use /queue on its own to see what’s next, or supply a song to add it. Choose Play next to put it at the front.',
        'Run /wayship to control a Zeta device. Use /link with your public ListenBrainz username for listening history and charts. Set `share: False` on a listening command to keep its reply private.',
    ].join('\n'));
}

export function interactions({ accounts, scrobbling, wayship, voice }) {
    async function playing(profile, source, explicitDevice, runPlayer, sessionMod) {
        if (source === 'listenbrainz' && explicitDevice) throw new BotError('Choose ListenBrainz or a Zeta device.');
        if (source === 'listenbrainz') listeningUsername(profile);
        const deviceOnly = source === 'zeta' || !!explicitDevice || sessionMod;
        let zeta = null;
        let wayshipError;
        if (source !== 'listenbrainz' && (profile.wayship || deviceOnly)) {
            try {
                zeta = await runPlayer({ action: 'status' });
            } catch (error) {
                if (deviceOnly) throw error;
                wayshipError = error;
            }
        }
        if (zeta && (deviceOnly || zeta.result.playback.track)) return playbackLabel(zeta);

        let items = [];
        let historyError;
        if (profile.listenbrainz) {
            try {
                items = await scrobbling.recent(profile.listenbrainz, 1, true);
            } catch (error) {
                historyError = error;
            }
        }
        const active = items.find(({ playing }) => playing);
        if (active) return trackCard('Now playing', active, 'ListenBrainz');
        const latest = items.sort((a, b) => b.time - a.time)[0];
        if (latest) {
            const time = latest.time > 0 && latest.time < 10_000_000_000 ? ` · <t:${Math.floor(latest.time)}:R>` : '';
            return trackCard('Last played', latest, `ListenBrainz${time}`);
        }
        if (zeta) return playbackLabel(zeta);
        if (wayshipError) throw wayshipError;
        if (historyError) throw historyError;
        if (!profile.listenbrainz) throw new BotError('Connect Zeta with /wayship or link your ListenBrainz username with /link.');
        return card('No listening activity', 'Play a track to start building your listening history.');
    }

    async function handleCommand(interaction, profile) {
        const { commandName, options, user } = interaction;
        const requested = options.getString('service');
        const device = options.getString('device');
        const targetDevice = device || voice?.deviceFor(interaction) || profile.defaultDevice?.id;
        const token = profile.wayship?.token;
        const source = commandName === 'playing' ? options.getString('source') ?? requested : null;
        const mod = source !== 'listenbrainz' && SESSION_PLAYBACK_COMMANDS.has(commandName)
            ? voice?.modControlFor?.(interaction) : null;
        const runPlayer = async (command) => {
            if (!mod) return wayship.run(token, command, targetDevice);
            if (device) throw new BotError('Leave the device option blank to control the Zeta voice player.');
            mod.assertActive();
            const hostToken = accounts.get(mod.owner).wayship?.token;
            if (!hostToken) throw new BotError('The Zeta voice host needs to reconnect Wayship.');
            const result = await wayship.run(hostToken, command, mod.deviceId, mod.assertActive);
            mod.assertActive();
            return result;
        };
        if (commandName !== 'unlink' && requested && requested !== 'listenbrainz') {
            throw new BotError('This command uses ListenBrainz. Run it again from the updated command menu.');
        }

        switch (commandName) {
            case 'help':
                return help();
            case 'profile': {
                const links = [];
                if (profile.listenbrainz) {
                    links.push(`**ListenBrainz** · [${clean(profile.listenbrainz)}](<${listenBrainzProfileUrl(profile.listenbrainz)}>)`);
                }
                if (profile.wayship) links.push(`**Wayship** · @${clean(profile.wayship.handle)}`);
                if (profile.defaultDevice) links.push(`**Default device** · ${clean(profile.defaultDevice.name)}`);
                return card('Your connections', links.length ? links.join('\n') : 'Use /link or /wayship to connect an account.');
            }
            case 'link': {
                const name = options.getString('username', true).trim();
                if (!name || /[\x00-\x1f\x7f]/.test(name)) throw new BotError('Enter a ListenBrainz username.');
                const username = await scrobbling.verify(name);
                accounts.set(user.id, 'listenbrainz', username);
                return card('Profile linked', `Linked **ListenBrainz** as **${clean(username)}**.`);
            }
            case 'unlink':
                if (requested !== 'listenbrainz' && requested !== 'wayship') throw new BotError('Choose ListenBrainz or Wayship.');
                if (!profile[requested]) return card('Already disconnected', 'There is no saved connection for this service.');
                accounts.set(user.id, requested, null);
                if (requested === 'wayship') {
                    voice?.stopFor(user.id);
                    accounts.set(user.id, 'defaultDevice', null);
                }
                return card('Connection removed', requested === 'wayship'
                    ? 'Wayship connection removed. You can revoke the Discord Bot connection from Wayship’s Connected apps page.'
                    : 'ListenBrainz profile removed.');
            case 'playing':
                return playing(profile, source, device, runPlayer, !!mod);
            case 'album': {
                const song = options.getString('song')?.trim();
                const { result: { track, album } } = await runPlayer({
                    action: 'album', ...(song && { query: song }),
                });
                if (!track) throw new BotError('Zeta could not find a track to look up.');
                if (!album) return trackCard('Album information unavailable', track);
                const url = secureUrl(album.url);
                return {
                    ...card(clean(album.title, 120), [
                        [clean(album.artist), clean(album.year, 16), album.trackCount > 0 && `${album.trackCount} tracks`]
                            .filter(Boolean).join(' · '),
                        album.tracks?.length && numberList(album.tracks, (entry) => trackLabel(entry, 75)),
                        url && `[Open album](<${url}>)`,
                    ].filter(Boolean).join('\n\n')),
                    thumbnail: album.coverUrl,
                };
            }
            case 'join': {
                const { deviceName, channelName } = await voice.join(interaction, token, device);
                return card('Zeta is in voice', `**${clean(deviceName)}** is sharing audio in **${clean(channelName)}**. Use /play to choose a song or /leave to stop sharing.`);
            }
            case 'leave':
                return voice.leave(interaction) ? card('Left the voice channel', 'Zeta audio sharing has ended.')
                    : card('Zeta is not in voice', 'Use /join from a voice channel to start sharing.');
            case 'givemod': {
                const member = options.getUser('user', true);
                const remove = options.getBoolean('remove') === true;
                const changed = voice.setModerator(interaction, member, remove);
                const label = `**${clean(member.globalName ?? member.username)}**`;
                if (remove) return changed ? card('Session mod removed', `${label} can no longer control this Zeta voice player.`)
                    : card('Not a session mod', `${label} does not have playback control in this session.`);
                return card('Session mod added', `${label} can use /play, /queue, and the other player controls while in this voice session. No Wayship link needed.`);
            }
            case 'recent': {
                const username = listeningUsername(profile);
                const tracks = (await scrobbling.recent(username, 5)).filter(({ playing }) => !playing);
                const lines = numberList(tracks, (track) => trackLabel(track, 75));
                return { ...card('Recent listens · ListenBrainz', lines || 'No recent listens found.'),
                    thumbnail: tracks.find((track) => track.coverUrl)?.coverUrl };
            }
            case 'toptracks': case 'topartists': {
                const kind = commandName === 'toptracks' ? 'tracks' : 'artists';
                const username = listeningUsername(profile);
                const period = options.getString('period') ?? 'month';
                const items = await scrobbling.top(username, kind, period);
                const lines = numberList(items, (track) => `${trackLabel(track, 65)} · ${Number(track.count) || 0} plays`);
                return card(`Top ${kind} · ${periods[period].name} · ListenBrainz`, lines || 'No top-list data for that period yet.');
            }
            case 'defaultdevice': {
                const clear = options.getBoolean('clear');
                if (clear && device) throw new BotError('Choose a device or clear the default.');
                if (clear) {
                    accounts.set(user.id, 'defaultDevice', null);
                    return card('Default device cleared', 'Zeta will pick an available player automatically.');
                }
                if (!device) return profile.defaultDevice
                    ? card('Default Zeta device', `**${clean(profile.defaultDevice.name)}** · \`${profile.defaultDevice.id}\``)
                    : card('No default device', 'Run /devices for an ID, then select it with /defaultdevice.');
                const [selected] = matchDevices(await wayship.devices(token), device);
                accounts.set(user.id, 'defaultDevice', { id: selected.id, name: selected.name });
                return card('Default device saved', `Commands will use **${clean(selected.name)}** unless you choose another device or join voice.`);
            }
            case 'devices': {
                const devices = await wayship.devices(token);
                if (!devices.length) return card('No online devices', 'Open Zeta and connect to Wayship.');
                const lines = devices.slice(0, 8).map(({ id, name, platform, playback }) => {
                    const status = { idle: 'Ready', playing: 'Playing', loading: 'Loading', paused: 'Paused' }[playback?.phase] ?? 'No reply';
                    const preferred = id === profile.defaultDevice?.id ? ' · Default' : '';
                    const deviceType = platform === 'android' ? ' · Android' : '';
                    const role = playback && !playback.controllable ? ' · following another player' : '';
                    return `**${clean(name, 60)}**${deviceType} · ${status}${preferred}${role}\n\`${id}\``;
                });
                if (devices.length > 8) lines.push(`…and ${devices.length - 8} more. Select by device name.`);
                return card('Your Zeta devices', lines.join('\n'));
            }
            case 'playnext':
            case 'queue': {
                const input = options.getString('song');
                const song = input?.trim();
                const position = options.getString('position');
                if (!song && (commandName === 'playnext' || input !== null || position)) throw new BotError('Enter a song to add to the queue.');
                if (song) {
                    const next = commandName === 'playnext' || position === 'next';
                    const { name, result } = await runPlayer({ action: next ? 'playnext' : 'enqueue', query: song });
                    return trackCard(next ? 'Playing next' : 'Added to queue', result.track, `Player · **${clean(name, 60)}**`);
                }
                const { name, result: { playback } } = await runPlayer({ action: 'status' });
                const lines = numberList(playback.queue, (track) => trackLabel(track, 75));
                const current = playback.track ? `**Current track** · ${trackLabel(playback.track, 75)}` : '';
                const upcoming = lines || 'The queue is empty. Use /queue with a song to add one.';
                return { ...card(`Up next on ${clean(name, 60)}`, [current, upcoming].filter(Boolean).join('\n\n')),
                    thumbnail: playback.track?.coverUrl || playback.queue[0]?.coverUrl };
            }
        }

        if (Object.hasOwn(retiredCommands, commandName)) throw new BotError(retiredCommands[commandName]);
        if (!Object.hasOwn(transport, commandName)) throw new BotError('Unknown Zeta command.');
        const song = options.getString('song')?.trim();
        if (commandName === 'play' && !song) throw new BotError('Enter a song title and artist.');
        const value = options.getInteger('percent') ?? options.getInteger('seconds');
        const { name, result } = await runPlayer({
            action: commandName,
            ...(song && { query: song }),
            ...(value !== null && { value }),
        });
        const target = `**${clean(name, 60)}**`;

        switch (commandName) {
            case 'play': return trackCard('Playing on Zeta', result.track, `Selected for playback on ${target}.`);
            case 'skip': return card('Skipped track', `Player · ${target}`);
            case 'previous': return card('Previous track', `Player · ${target}`);
            case 'pause': return card('Paused', `Player · ${target}`);
            case 'unpause': return card('Resumed', `Player · ${target}`);
            case 'seek': return card('Seek', `Sent to ${target} at **${clock(value)}**.`);
            case 'volume': return card('Volume changed', `Volume set to **${value}%** on ${target}.`);
            case 'lyrics': {
                const title = `Lyrics · ${trackLabel(result.track, 95)}`;
                const text = escapeMarkdown(result.lyrics);
                const limit = canEmbed(interaction) ? 4096 : 1980 - title.length;
                if (text.length <= limit) return card(title, text);
                if (!interaction.inGuild() || interaction.appPermissions?.has(PermissionFlagsBits.AttachFiles)) {
                    return { ...card(title, 'Full lyrics attached.'), files: [new AttachmentBuilder(Buffer.from(result.lyrics), { name: 'lyrics.txt' })] };
                }
                return card(title, `${text.slice(0, limit - 36)}…\n\nRun /lyrics in a DM for the full text.`);
            }
        }
    }

    return async function onInteraction(interaction) {
        const receivedAt = Date.now();
        try {
            if (interaction.isButton() && interaction.customId === CONNECT_BUTTON) {
                await interaction.showModal(tokenModal());
                return;
            }
            if (interaction.isModalSubmit() && interaction.customId === CONNECT_MODAL) {
                await interaction.deferReply(visibility(interaction, true));
                const connection = await wayship.verify(interaction.fields.getTextInputValue('token').trim());
                accounts.set(interaction.user.id, 'wayship', connection);
                await interaction.editReply(replyOptions(interaction,
                    card('Connected to Wayship', `Signed in as **@${clean(connection.handle)}**. Try /devices or /playing.`)));
                return;
            }
            if (!interaction.isChatInputCommand()) return;

            const display = visibility(interaction, PRIVATE_COMMANDS.has(interaction.commandName), interaction.options.getBoolean('share'));
            await interaction.deferReply(display);
            const profile = accounts.get(interaction.user.id);
            if (interaction.commandName === 'wayship') {
                await interaction.editReply(replyOptions(interaction, wayshipPrompt(profile.wayship?.handle)));
                return;
            }

            const result = await handleCommand(interaction, profile);
            await interaction.editReply(replyOptions(interaction, result));
        } catch (error) {
            // Avoid logging HTTP bodies or modal input that could contain a token.
            if (!(error instanceof BotError)) {
                console.error('Discord interaction failed', error.name, error.code ?? '', {
                    command: interaction.commandName,
                    queuedMs: receivedAt - (interaction.createdTimestamp ?? receivedAt),
                    elapsedMs: Date.now() - receivedAt,
                    acknowledged: interaction.deferred || interaction.replied || false,
                });
            }
            if (error.code === 10062 || error.code === 40060) return;
            const message = error instanceof BotError ? clean(error.message, 450) : 'Zeta could not finish that command. Try again.';
            const response = { ...card('Zeta couldn’t complete that', message), color: ERROR };
            await (interaction.deferred
                ? interaction.editReply(replyOptions(interaction, response))
                : interaction.reply(immediateReply(interaction, response, visibility(interaction, true)))).catch(() => {});
        }
    };
}
