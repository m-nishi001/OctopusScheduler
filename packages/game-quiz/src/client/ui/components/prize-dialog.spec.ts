import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import PrizeDialog from './prize-dialog.vue';

const mountDialog = (props: Record<string, unknown>) =>
    mount(PrizeDialog, {
        props: { visible: true, prizeName: '景品A', prizeImageUrl: null, ...props },
        global: { stubs: { teleport: true } },
    });

describe('PrizeDialog', () => {
    it('visible=false では何も描画しない', () => {
        const w = mountDialog({ visible: false });
        expect(w.find('.prize-dialog-overlay').exists()).toBe(false);
    });

    it('画像ありでは no-image クラスが付かず、画像・景品名・当選者名を表示する', () => {
        const w = mountDialog({ prizeImageUrl: '/a.png', winnerName: '山田' });
        expect(w.find('.prize-dialog').classes()).not.toContain('no-image');
        expect(w.find('.prize-image img').attributes('src')).toBe('/a.png');
        expect(w.find('.prize-name').text()).toBe('景品A');
        expect(w.find('.winner-name').text()).toContain('山田');
    });

    it('画像なしでは no-image クラスが付き、画像を描画しない', () => {
        const w = mountDialog({ prizeImageUrl: null });
        expect(w.find('.prize-dialog').classes()).toContain('no-image');
        expect(w.find('.prize-image').exists()).toBe(false);
    });

    it('閉じるボタンで close を発火する', async () => {
        const w = mountDialog({});
        await w.find('.close-button').trigger('click');
        expect(w.emitted('close')).toHaveLength(1);
    });
});
