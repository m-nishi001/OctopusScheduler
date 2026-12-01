import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import UiNotice from './ui-notice.vue';

describe('UiNotice', () => {
    it('出たら、見える位置までスクロールする', () => {
        const scroll = vi.fn();
        HTMLElement.prototype.scrollIntoView = scroll;
        mount(UiNotice, { props: { message: '失敗' } });
        expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
        delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    });

    it('文言を出し、ボタンの文言があるときだけボタンを出して押下を知らせる', async () => {
        expect(mount(UiNotice, { props: { message: '失敗' } }).find('button').exists()).toBe(false);
        const wrapper = mount(UiNotice, { props: { message: '失敗', actionLabel: '再試行' } });
        expect(wrapper.text()).toContain('失敗');
        await wrapper.get('button').trigger('click');
        expect(wrapper.emitted('action')).toHaveLength(1);
    });
});
