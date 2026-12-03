<template>
    <Teleport to="body">
        <div v-if="visible" class="prize-dialog-overlay">
            <div class="prize-dialog" :class="{ 'no-image': !prizeImageUrl }">
                <h2>おめでとうございます！</h2>
                <div v-if="winnerName" class="winner-name">{{ winnerName }} さん</div>
                <div v-if="prizeImageUrl" class="prize-image">
                    <img :src="prizeImageUrl" alt="当選景品" />
                </div>
                <div v-if="prizeName" class="prize-name">
                    {{ prizeName }}
                </div>
                <button @click="handleClose" class="close-button">閉じる</button>
            </div>
        </div>
    </Teleport>
</template>

<script setup lang="ts">
defineProps<{
    visible: boolean;
    prizeName: string | null;
    prizeImageUrl: string | null;
    winnerName?: string;
}>();

const emit = defineEmits<{
    close: [];
}>();

const handleClose = () => {
    emit('close');
};
</script>

<style scoped>
.prize-dialog-overlay {
    position: fixed;
    inset: 0;
    padding: 12px;
    display: grid;
    place-items: center;
    background-color: rgba(0, 0, 0, 0.85);
    z-index: 10000;
}

.prize-dialog {
    width: calc(100vw - 24px);
    height: calc(100vh - 24px);
    max-width: none;
    max-height: none;
    box-sizing: border-box;
    background: radial-gradient(ellipse at 50% 0%, #1b2a5c 0%, #0a0f26 55%, #000 100%);
    color: #fff;
    border: 2px solid rgba(255, 215, 0, 0.65);
    border-radius: 16px;
    box-shadow: 0 0 40px rgba(255, 215, 0, 0.25);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: clamp(8px, 1.5vh, 16px);
    padding: clamp(12px, 2vh, 24px) clamp(16px, 3vw, 32px);
    text-align: center;
}

.prize-dialog.no-image {
    height: auto;
    min-height: 46vh;
    padding: clamp(32px, 6vh, 64px) clamp(24px, 5vw, 72px);
}

h2,
.winner-name,
.prize-name {
    flex: 0 0 auto;
    margin: 0;
}

h2 {
    font-size: clamp(1.25rem, 3.2vh, 2.4rem);
    font-weight: 900;
    letter-spacing: 0.15em;
    background: linear-gradient(180deg, #fff6c8, #ffd700 55%, #c88a00);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
    filter: drop-shadow(0 0 8px rgba(255, 215, 0, 0.35));
}

.winner-name {
    font-size: clamp(1.4rem, 4vh, 3rem);
    font-weight: 800;
    color: #fff;
    text-shadow: 0 0 14px rgba(255, 215, 0, 0.45);
}

.prize-name {
    font-size: clamp(1.2rem, 3.2vh, 2.4rem);
    font-weight: 800;
    color: #ffd700;
    text-shadow: 0 2px 8px rgba(0, 0, 0, 0.7);
}

.prize-image {
    flex: 1 1 0;
    width: 100%;
    min-height: 0;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: center;
}

.prize-image img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
}

.close-button {
    flex: 0 0 auto;
    margin-top: 4px;
    padding: clamp(10px, 1.5vh, 14px) clamp(24px, 4vw, 40px);
    font-size: clamp(1rem, 2.2vh, 1.35rem);
    font-weight: 700;
    border-radius: 9999px;
    background-color: #10b981;
    color: white;
    border: none;
    cursor: pointer;
}

.close-button:hover {
    background-color: #059669;
}
</style>
