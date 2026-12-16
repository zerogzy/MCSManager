<script setup lang="ts">
import CopyButton from "@/components/CopyButton.vue";
import { useSftp } from "@/hooks/useSftp";
import { t } from "@/lang/i18n";
import { buildWinscpLink } from "@/tools/sftp";
import dayjs from "dayjs";
import { computed, ref } from "vue";

const props = defineProps<{
  instanceId: string;
  daemonId: string;
}>();

const { state, openDialog, closeDialog, generatePassword, resetPassword, disablePassword } =
  useSftp(props.instanceId, props.daemonId);

const details = computed(() => state.details);
// Reset / disable confirmations open over this element (design D3).
const body = ref<HTMLElement | null>(null);
const formatTime = (ts?: number) => (ts ? dayjs(ts).format("YYYY-MM-DD HH:mm") : "");

// Right after generate / reset the link carries the password and saves the site
// "<account>@<host>:<port>"; afterwards it opens that site, or connects when the
// site does not exist (design D11).
const winscpLink = computed(() =>
  details.value
    ? buildWinscpLink({
        host: details.value.host,
        port: details.value.port,
        account: details.value.account,
        fingerprint: details.value.fingerprint,
        password: state.password || undefined
      })
    : ""
);

defineExpose({ open: openDialog, loading: computed(() => state.loading) });
</script>

<template>
  <a-modal
    :open="state.open"
    :title="t('TXT_CODE_sftp.dialogTitle')"
    :footer="null"
    width="560px"
    centered
    destroy-on-close
    @cancel="closeDialog"
  >
    <div v-if="details" ref="body" class="sftp-dialog">
      <div class="sftp-info">
        <div class="sftp-info-row">
          <span class="sftp-k">{{ t("TXT_CODE_sftp.host") }}</span>
          <span class="sftp-v" data-testid="sftp-host">{{ details.host }}</span>
          <CopyButton size="small" type="text" :value="details.host" />
        </div>
        <div class="sftp-info-row">
          <span class="sftp-k">{{ t("TXT_CODE_sftp.portLabel") }}</span>
          <span class="sftp-v" data-testid="sftp-port">{{ details.port }}</span>
          <CopyButton size="small" type="text" :value="String(details.port)" />
        </div>
        <div class="sftp-info-row">
          <span class="sftp-k">{{ t("TXT_CODE_sftp.account") }}</span>
          <span class="sftp-v" data-testid="sftp-account">{{ details.account }}</span>
          <a-typography-text type="secondary" class="sftp-hint">
            {{ t("TXT_CODE_sftp.accountHint") }}
          </a-typography-text>
          <CopyButton size="small" type="text" :value="details.account" />
        </div>
      </div>

      <div class="sftp-section">
        <div class="sftp-status">
          <span class="sftp-section-title">{{ t("TXT_CODE_sftp.passwordTitle") }}</span>
          <template v-if="details.password.active">
            <a-badge status="success" :text="t('TXT_CODE_sftp.enabled')" />
            <a-typography-text type="secondary" class="sftp-time" data-testid="sftp-created-at">
              {{ t("TXT_CODE_sftp.createdAt", { time: formatTime(details.password.createdAt) }) }}
            </a-typography-text>
            <span class="sftp-actions">
              <a-button
                type="link"
                size="small"
                data-testid="sftp-reset"
                @click="resetPassword(body)"
              >
                {{ t("TXT_CODE_sftp.reset") }}
              </a-button>
              <a-button
                type="link"
                size="small"
                danger
                data-testid="sftp-disable"
                @click="disablePassword(body)"
              >
                {{ t("TXT_CODE_sftp.disable") }}
              </a-button>
            </span>
          </template>
          <a-badge v-else status="default" :text="t('TXT_CODE_sftp.notEnabled')" />
        </div>

        <template v-if="!details.password.active">
          <a-button
            type="primary"
            size="large"
            :loading="state.loading"
            data-testid="sftp-generate"
            @click="generatePassword"
          >
            {{ t("TXT_CODE_sftp.generatePassword") }}
          </a-button>
          <p class="sftp-note">{{ t("TXT_CODE_sftp.passwordNote") }}</p>
        </template>

        <template v-else>
          <template v-if="state.password">
            <div class="sftp-pwbox">
              <span class="sftp-v" data-testid="sftp-password">{{ state.password }}</span>
              <CopyButton size="small" type="text" :value="state.password" />
            </div>
            <p class="sftp-note sftp-warn">{{ t("TXT_CODE_sftp.passwordOnce") }}</p>
          </template>
          <template v-else>
            <div class="sftp-pwbox sftp-hidden" data-testid="sftp-password-hidden">
              <span class="sftp-v">••••••••••••••••••••••••</span>
            </div>
            <p class="sftp-note">{{ t("TXT_CODE_sftp.passwordHidden") }}</p>
          </template>
          <div class="sftp-launch">
            <a-button type="primary" size="large" :href="winscpLink" data-testid="sftp-winscp">
              {{ t("TXT_CODE_sftp.openWinscp") }}
            </a-button>
          </div>
        </template>
      </div>
    </div>
  </a-modal>
</template>

<style lang="scss" scoped>
.sftp-info {
  background: var(--color-gray-2, rgba(0, 0, 0, 0.03));
  border-radius: 8px;
  padding: 4px 14px;
  margin-top: 6px;
}
.sftp-info-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 0;
  border-bottom: 1px solid var(--color-gray-4, rgba(0, 0, 0, 0.06));
  &:last-child {
    border-bottom: 0;
  }
}
.sftp-k {
  width: 64px;
  flex: none;
  opacity: 0.65;
}
.sftp-v {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, Consolas, "Courier New", monospace;
  word-break: break-all;
}
.sftp-hint {
  font-size: 12px;
  white-space: nowrap;
}
.sftp-section {
  margin-top: 18px;
}
.sftp-section-title {
  font-weight: 600;
}
.sftp-status {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.sftp-time {
  font-size: 13px;
}
.sftp-actions {
  margin-left: auto;
}
.sftp-pwbox {
  display: flex;
  align-items: center;
  gap: 10px;
  border: 1px dashed var(--color-gray-5, #d9d9d9);
  border-radius: 6px;
  padding: 6px 12px;
  &.sftp-hidden .sftp-v {
    opacity: 0.5;
  }
}
.sftp-note {
  opacity: 0.65;
  font-size: 13px;
  margin: 8px 0 0;
}
.sftp-warn {
  color: #ad6800;
  opacity: 1;
}
.sftp-launch {
  margin-top: 14px;
}
</style>
