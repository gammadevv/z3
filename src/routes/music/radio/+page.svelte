<script lang="ts">
    import LiveRadio from '$lib/components/LiveRadio.svelte';
</script>

<svelte:head><title>Live radio · Zeta</title></svelte:head>

<div class="radio-page">
    <h1>Live radio</h1>
    <LiveRadio />
</div>

<style>
    .radio-page { width: min(760px, 100%); margin-inline: auto; padding: 12px clamp(16px, 4vw, 36px); }
    h1 { margin: 0 0 20px; font-size: clamp(1.7rem, 4vw, 2.5rem); }
</style>
