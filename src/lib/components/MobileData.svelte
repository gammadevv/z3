<script module lang="ts">
    import { onMount } from "svelte";
    import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
    import { mobileYoutube } from "$lib/android/youtube-network";
    import { toasts } from "$lib/state/toast.svelte";

    type Status = { enabled: boolean };
    const network = registerPlugin<{
        status(): Promise<Status>;
        setCellular(options: Status): Promise<Status>;
        addListener(event: 'change', listener: (status: Status) => void): Promise<PluginListenerHandle>;
    }>('ZetaNetwork');
</script>

<script lang="ts">
    let enabled = $state(false);
    let busy = $state(true);

    onMount(() => {
        const listener = network.addListener('change', status => {
            enabled = status.enabled;
            mobileYoutube.reset();
        });
        void network.status().then(status => {
            enabled = status.enabled;
            busy = false;
        }).catch(error => toasts.error(error));
        return () => { void listener.then(handle => handle.remove()); };
    });

    async function toggle() {
        busy = true;
        try {
            enabled = (await network.setCellular({ enabled: !enabled })).enabled;
            mobileYoutube.reset();
            toasts.info(enabled ? 'Zeta is using mobile data. Retry your search or song.' : 'Using the default connection.');
        } catch (error) { toasts.error(error); }
        finally { busy = false; }
    }
</script>

<div>
    <strong>Use mobile data on Wi-Fi</strong>
    <p>{busy ? 'Checking mobile connection…' : enabled ? 'On for this session. Background playback and downloads can use mobile data.' : 'If Wi-Fi blocks music, use mobile data for Zeta until you turn this off or close the app. Data charges may apply.'}</p>
</div>
<button class="switch" role="switch" aria-label="Use mobile data on Wi-Fi" aria-checked={enabled} disabled={busy} onclick={toggle}></button>

<style>
    strong { font-weight: 650; }
    p { color: var(--text-3); font-size: 13px; margin-top: 2px; }
</style>
