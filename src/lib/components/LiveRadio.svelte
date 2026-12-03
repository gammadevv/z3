<script lang="ts">
    import { onMount } from 'svelte';
    import Icon from '$lib/components/Icon.svelte';
    import { ANOMALY_FM_URL, anomalyFmStatus, isLiveRadio } from '$lib/live-radio';
    import { playerState, toggleAnomalyFm } from '$lib/state/player.svelte';

    let { home = false }: { home?: boolean } = $props();
    let status = $state<string | null>(null);
    const selected = $derived(isLiveRadio(playerState.currentTrack?.id));
    const tuned = $derived(selected && !playerState.paused);
    const tuning = $derived(tuned && playerState.isLoading);

    onMount(() => {
        const lifetime = new AbortController();
        async function refresh() {
            if (document.hidden) return;
            try {
                const response = await fetch(ANOMALY_FM_URL + 'feed/status.json', {
                    cache: 'no-store',
                    signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(7000)]),
                });
                if (!response.ok) throw new Error('Station status is unavailable.');
                status = anomalyFmStatus(await response.json());
            } catch {
                if (!lifetime.signal.aborted) status = null;
            }
        }
        void refresh();
        const timer = setInterval(refresh, 20_000);
        return () => { lifetime.abort(); clearInterval(timer); };
    });
</script>

<section class="station" class:home class:tuned aria-label="Anomaly FM live radio">
    <div class="receiver" aria-hidden="true"><Icon name="radio" /></div>
    <div class="body">
        {#if home}<span class="kicker">Live radio</span>{/if}
        <h2>{#if home}<a href="/music/radio">Anomaly FM</a>{:else}Anomaly FM{/if}</h2>
        <p aria-live="polite">{tuning ? 'Tuning in…' : status || 'Internet radio from anomaly.fm'}</p>
    </div>
    <button type="button" class="btn btn-primary" onclick={toggleAnomalyFm}>
        <Icon name={tuned ? 'square' : 'play'} />
        {tuned ? 'Stop radio' : 'Tune in'}
    </button>
</section>

<style>
    .station {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: clamp(12px, 2vw, 22px);
        padding: clamp(13px, 2.3vw, 24px);
        border: 1px solid color-mix(in srgb, var(--accent, #b596fc) 24%, transparent);
        border-radius: 24px;
        background: radial-gradient(ellipse at 0% 0%, rgba(144, 104, 227, .2), transparent 58%),
            rgba(24, 20, 36, .86);
    }
    .station.home {
        gap: 12px;
        padding: 12px 14px;
        border-radius: 18px;
        background: color-mix(in srgb, var(--accent, #b596fc) 8%, rgb(20 17 29 / .86));
    }
    .home .receiver {
        inline-size: 42px;
        border-radius: 12px;
    }
    .home h2 { font-size: .98rem; }
    .home button { min-height: 36px; }
    .receiver {
        display: grid;
        place-items: center;
        inline-size: clamp(42px, 7vw, 70px);
        aspect-ratio: 1;
        border-radius: 20px;
        background: rgba(164, 126, 255, .12);
        border: 1px solid rgba(190, 155, 255, .22);
        color: #dbc5ff;
    }
    .receiver :global(svg) { width: 52%; height: 52%; stroke-width: 1.35; }
    .tuned .receiver { color: #b5f3d4; border-color: rgba(182, 238, 213, .4); }
    .body { min-width: 0; }
    .kicker { font-size: .75rem; color: #d0b9f2; }
    h2 { margin: 0; font-size: clamp(1.05rem, 2vw, 1.45rem); }
    h2 a { color: inherit; text-decoration: none; }
    h2 a:hover { text-decoration: underline; }
    p { margin: 3px 0 0; color: #c8bdd8; font-size: .85rem; overflow-wrap: anywhere; }
    button { white-space: nowrap; }
    @media (max-width: 400px) {
        .station { column-gap: 10px; }
        .station button { padding-inline: 10px; }
    }
</style>
