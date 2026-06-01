<script lang="ts">
  // Svelte integration via the bundled adapter. `svelteStore` wraps a
  // ai-router Signal in Svelte's $store contract (synchronous fire on
  // subscribe), letting you use Signals directly in templates.
  import type { Control } from 'ai-router';
  import { svelteStore } from 'ai-router/svelte';

  export let control: Control;

  $: status = svelteStore(control.status);
  $: progress = svelteStore(control.progress);
  $: current = svelteStore(control.current);
</script>

{#if $status === 'preparing'}
  <p>Loading better model… {Math.round(($progress ?? 0) * 100)}%</p>
{:else}
  <p>{$current.id}</p>
{/if}
