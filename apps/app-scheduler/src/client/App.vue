<script setup lang="ts">
import { watch } from 'vue';
import HostAgentBadge from './ui/pages/session/components/host-agent-badge.vue';
import { useAuthSession } from './control/auth/auth-session';
import { startAdminPull, stopAdminPull } from './ui/composables/use-admin-pull';

// 素材と予定イベントの取り込み(サーバー → 端末の控え)は、管理者としてログインしている間、どの画面でも動かす。
const { currentMember } = useAuthSession();
watch(
    () => currentMember.value?.isAdmin === true,
    (admin) => (admin ? startAdminPull() : stopAdminPull()),
    { immediate: true }
);
</script>

<template>
    <div>
        <router-view />
        <HostAgentBadge />
    </div>
</template>

<style scoped></style>
