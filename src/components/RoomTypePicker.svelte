<script lang="ts">
import { roomTypeDisplay, roomTypeOptions } from "../lib/room-type/room-type";
// biome-ignore lint/correctness/noUnusedImports: used in the template below, which Biome does not parse for .svelte files
import { BUTTON_PRIMARY, BUTTON_SECONDARY, FIELD_WRAPPER, INPUT, LABEL } from "../lib/ui/classes";

// #1136: the same select-plus-"Add" dialog as MediumPicker.svelte. There's no
// picklist to write to: a new type is kept by the viewing that has it, and is
// offered again once it's in the history.
interface Props {
	idPrefix: string;
	// Room types of the logged viewings.
	inUse: (string | undefined)[];
	// The stored spelling, "" for none.
	value: string;
	// Types added in the open form. The form holds them, because this field is
	// unmounted while another medium is selected.
	added: string[];
}

// biome-ignore lint/correctness/noUnusedVariables: idPrefix is read in the template below, which Biome does not parse for .svelte files
let { idPrefix, inUse, value = $bindable(), added = $bindable() }: Props = $props();

const options = $derived(roomTypeOptions([...inUse, ...added, value]));
// The option that stands for the stored value. Only choosing another changes
// it, so saving other fields keeps its spelling (#1136).
// biome-ignore lint/correctness/noUnusedVariables: read in the template below, which Biome does not parse for .svelte files
const selected = $derived(value ? roomTypeDisplay(value, options) : "");

let dialogEl = $state<HTMLDialogElement>();
let newName = $state("");

// biome-ignore lint/correctness/noUnusedVariables: bound in the template below, which Biome does not parse for .svelte files
function startAdd() {
	newName = "";
	dialogEl?.showModal();
}

// biome-ignore lint/correctness/noUnusedVariables: bound in the template below, which Biome does not parse for .svelte files
function handleAdd() {
	const name = newName.trim();
	if (!name) return;
	value = roomTypeDisplay(name, options);
	added = [...added, value];
	dialogEl?.close();
}
</script>

<div class={FIELD_WRAPPER}>
  <label class={LABEL} for={`${idPrefix}-room-type`}>Room type (optional)</label>
  <select
    class={INPUT}
    id={`${idPrefix}-room-type`}
    bind:value={() => selected, (next) => (value = next)}
  >
    <option value="">No room type</option>
    {#each options as option (option)}
      <option value={option}>{option}</option>
    {/each}
  </select>
</div>

<button type="button" class={`${BUTTON_SECONDARY} self-start`} onclick={startAdd}>
  Add room type
</button>

<dialog
  bind:this={dialogEl}
  aria-label="Add a new room type"
  class="max-w-sm rounded-lg border border-slate-200 bg-white p-4 text-slate-900 shadow-lg backdrop:bg-slate-900/40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
  onclick={(event) => {
    if (event.target === dialogEl) dialogEl?.close();
  }}
>
  <div class="flex flex-col gap-3">
    <h2 class="text-base font-semibold text-slate-900 dark:text-slate-100">Add a new room type</h2>
    <div class={FIELD_WRAPPER}>
      <label class={LABEL} for={`${idPrefix}-add-room-type-name`}>Name</label>
      <!-- Not `required`: see MediumPicker.svelte. -->
      <input
        class={INPUT}
        id={`${idPrefix}-add-room-type-name`}
        type="text"
        bind:value={newName}
        onkeydown={(event) => {
          if (event.key !== "Enter") return;
          // Without this, Enter goes on to press the button that gets focus back.
          event.preventDefault();
          handleAdd();
        }}
      />
    </div>
    <div class="flex gap-2">
      <button type="button" class={`${BUTTON_PRIMARY} self-start`} onclick={handleAdd}>Add</button>
      <button
        type="button"
        class={`${BUTTON_SECONDARY} self-start`}
        onclick={() => dialogEl?.close()}
      >
        Cancel
      </button>
    </div>
  </div>
</dialog>
