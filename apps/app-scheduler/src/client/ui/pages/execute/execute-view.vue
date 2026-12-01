<script setup lang="ts">
import { container } from 'tsyringe';
import { ScheduledEventRun } from '../../../control/app-event/scheduled-event-run';

// 予定イベントの手動実行は、途中でこの画面へ移る。実行している間だけ、中断ボタンを出す
const scheduledRun = container.resolve(ScheduledEventRun);
const running = scheduledRun.running;
</script>

<template>
    <div class="execute-screen">
        <div class="execute-content">
            <router-view />
        </div>
        <button v-if="running" type="button" class="execute-interrupt" data-testid="interrupt-events" @click="scheduledRun.interrupt()">
            実行を中断(Esc)
        </button>
    </div>
</template>

<style scoped>
.execute-interrupt {
    position: fixed;
    top: 12px;
    right: 12px;
    z-index: 30000;
    padding: 8px 16px;
    border: 1px solid #fff;
    border-radius: 6px;
    background: rgba(180, 35, 24, 0.9);
    color: #fff;
    cursor: pointer;
}

.execute-screen {
    background: #000;
    width: 100vw;
    height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #fff;
    position: relative;
}

.execute-content {
    width: 100vw;
    height: 100vh;
    position: relative;
    overflow: hidden;
}

/* Ensure the routed component (root element rendered by <router-view>) fills the container */
:deep(.execute-content > *) {
    display: block;
    width: 100%;
    height: 100%;
}
</style>
