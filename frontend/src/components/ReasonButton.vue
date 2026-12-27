<script setup lang="ts">
import { message } from "ant-design-vue";

// A button that says why it is disabled: on hover, and on a tap where there is
// no hover. All attributes go to the button. A click on the disabled button ends
// here: something clickable around it, like an instance card, must not react.

defineOptions({ inheritAttrs: false });

const props = defineProps<{
  /** Disables the button and is shown to the user. Empty for an enabled button. */
  reason?: string;
}>();

const onPointerUp = (event: PointerEvent) => {
  if (props.reason && event.pointerType !== "mouse") message.info(props.reason);
};
</script>

<template>
  <a-button v-if="!reason" v-bind="$attrs">
    <slot></slot>
  </a-button>
  <a-tooltip v-else :title="reason">
    <span class="reason-button" :data-reason="reason" @click.stop @pointerup="onPointerUp">
      <a-button v-bind="$attrs" disabled>
        <slot></slot>
      </a-button>
    </span>
  </a-tooltip>
</template>

<style lang="scss" scoped>
.reason-button {
  display: inline-block;
  cursor: not-allowed;

  // Otherwise the disabled button swallows the pointer events.
  :deep(.ant-btn) {
    pointer-events: none;
  }
}

// The distance that ant-design gives to neighbouring buttons in a dialog.
:global(.ant-modal-footer .ant-btn + .reason-button),
:global(.ant-modal-footer .reason-button + .ant-btn),
:global(.ant-modal-footer .reason-button + .reason-button) {
  margin-inline-start: 8px;
}
</style>
