import {
    ApplicationCommandType, ApplicationIntegrationType, InteractionContextType, SlashCommandBuilder,
} from 'discord.js';
import { DISCORD_QUERY_LIMIT } from '../src/lib/wayship-discord.ts';
import { periods } from './scrobbling.mjs';

const periodChoices = Object.entries(periods).map(([value, period]) => ({ name: period.name, value }));
const command = (name, description) => new SlashCommandBuilder()
    .setName(name).setDescription(description)
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall)
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel);

const playingSource = (builder) => builder.addStringOption((option) => option
    .setName('source').setDescription('Where to look for playback (default: Zeta first)')
    .addChoices({ name: 'Zeta device', value: 'zeta' }, { name: 'ListenBrainz', value: 'listenbrainz' }));
const device = (builder) => builder.addStringOption((option) => option
    .setName('device').setDescription('Zeta device name or ID from /devices').setMaxLength(64));
const query = (builder, required = true) => builder.addStringOption((option) => option
    .setName('song').setDescription('Song title and artist').setMinLength(1).setMaxLength(DISCORD_QUERY_LIMIT).setRequired(required));
const share = (builder) => builder.addBooleanOption((option) => option
    .setName('share').setDescription('Set to False to keep the reply private'));
const voiceCommand = (name, description) => command(name, description)
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall).setContexts(InteractionContextType.Guild);

export const transport = {
    play: 'Play a song on a linked Zeta device',
    skip: 'Skip to the next track',
    previous: 'Go back to the previous track',
    pause: 'Pause playback in Zeta',
    unpause: 'Resume playback in Zeta',
    volume: 'Set the Zeta player volume',
    seek: 'Jump to a position in the current track',
    lyrics: 'Look up lyrics in Zeta',
};

function transportCommand(name, description) {
    const builder = command(name, description);
    if (name === 'play' || name === 'lyrics') query(builder, name !== 'lyrics');
    if (name === 'volume') builder.addIntegerOption((option) => option
        .setName('percent').setDescription('Volume from 0 to 100').setMinValue(0).setMaxValue(100).setRequired(true));
    if (name === 'seek') builder.addIntegerOption((option) => option
        .setName('seconds').setDescription('Seconds from the start').setMinValue(0).setMaxValue(86_400).setRequired(true));
    return device(builder);
}

export const commands = [
    command('help', 'Show Zeta Discord commands'),
    command('wayship', 'Connect your Discord account to Wayship'),
    command('link', 'Link your public ListenBrainz profile')
        .addStringOption((option) => option.setName('username').setDescription('Your public profile username')
            .setMinLength(1).setMaxLength(128).setRequired(true)),
    command('unlink', 'Remove a saved connection').addStringOption((option) => option
        .setName('service').setDescription('Connection to remove').setRequired(true)
        .addChoices({ name: 'ListenBrainz', value: 'listenbrainz' }, { name: 'Wayship', value: 'wayship' })),
    command('profile', 'See your linked music accounts'),
    share(device(playingSource(command('playing', 'Share what you are listening to with artwork and playback progress')))),
    share(command('recent', 'Show your five most recent ListenBrainz listens')),
    ...['tracks', 'artists'].map((kind) => share(command(`top${kind}`, `Show your most-listened-to ${kind} on ListenBrainz`)
        .addStringOption((option) => option.setName('period').setDescription('Time period').addChoices(...periodChoices)))),
    command('devices', 'List online Zeta devices on your Wayship account'),
    device(command('defaultdevice', 'Show or set your default Zeta player'))
        .addBooleanOption((option) => option.setName('clear').setDescription('Remove your saved default device')),
    share(device(query(command('album', 'Show album art and release details for a track'), false))),
    device(voiceCommand('join', 'Play your desktop Zeta audio in your voice channel')),
    voiceCommand('leave', 'Stop sharing Zeta audio and leave the voice channel'),
    voiceCommand('givemod', 'Give someone playback control for this Zeta voice session')
        .addUserOption((option) => option.setName('user').setDescription('Person in your voice channel').setRequired(true))
        .addBooleanOption((option) => option.setName('remove').setDescription('Set to True to take away playback control')),
    device(query(command('playnext', 'Put a song at the front of the Zeta queue'))),
    device(query(command('queue', 'See what is coming up or add a song'), false)
        .addStringOption((option) => option.setName('position').setDescription('Where to add the song (default: end)')
            .addChoices({ name: 'Play next', value: 'next' }, { name: 'End of queue', value: 'end' }))),
    ...Object.entries(transport).map(([name, description]) => transportCommand(name, description)),
].map((builder) => builder.toJSON());

export const retiredCommands = {
    nowplaying: 'Use /playing for artwork and playback progress.',
    enqueue: 'Use /queue with a song to add it to the end.',
};

export function commandsForInstallTypes(config) {
    if (!config) return commands;
    return commands.map((command) => ({
        ...command,
        integration_types: command.integration_types.filter((type) => Object.hasOwn(config, type)),
        contexts: Object.hasOwn(config, ApplicationIntegrationType.UserInstall) ? command.contexts
            : command.contexts.filter((context) => context !== InteractionContextType.PrivateChannel),
    })).filter((command) => command.integration_types.length);
}

export async function syncZetaCommands(application) {
    // Compare the JSON Discord receives. Builders leave undefined properties
    // on command objects, while Discord returns explicit defaults for them.
    const desired = commandsForInstallTypes(application.integrationTypesConfig)
        .map((command) => JSON.parse(JSON.stringify(command)));
    const registered = await application.commands.fetch({ withLocalizations: true });
    const slashByName = new Map([...registered.values()]
        .filter(({ type }) => type === ApplicationCommandType.ChatInput)
        .map((entry) => [entry.name, entry]));

    // Upsert Zeta's slash commands without changing unrelated commands.
    const changed = desired.filter((command) => !slashByName.get(command.name)?.equals(command));
    await Promise.all(changed.map((command) => application.commands.create(command)));
    const retired = Object.keys(retiredCommands).flatMap((name) => {
        const entry = slashByName.get(name);
        return entry ? [entry] : [];
    });
    for (const entry of retired) {
        try {
            await application.commands.delete(entry.id);
        } catch (error) {
            if (error.code !== 10063) throw error; // Already removed by another sync.
        }
    }
    return { total: desired.length, updated: changed.length, removed: retired.length };
}
