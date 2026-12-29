// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { queryUi, getUiRoot, deepActiveElement, disposeUiRoot } from '../ui/root';
import { createCommentPopover } from '../toolbar/comment-popover';

describe('CommentPopover (unified)', () => {
  let onSubmit: ReturnType<typeof vi.fn>;
  let onCancel: ReturnType<typeof vi.fn>;
  let popover: ReturnType<typeof createCommentPopover>;

  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    disposeUiRoot();
    onSubmit = vi.fn();
    onCancel = vi.fn();
    popover = createCommentPopover({ onSubmit, onCancel });
  });

  afterEach(() => {
    popover.dispose();
  });

  it('show() renders a textarea', () => {
    popover.show({ anchor: null, mode: 'new' });
    expect(queryUi('textarea')).toBeTruthy();
    expect(popover.isVisible()).toBe(true);
  });

  it('show() with initialValue prefills the textarea in edit mode', () => {
    popover.show({ anchor: null, initialValue: 'my comment', mode: 'edit', entryId: 'e-1' });
    const ta = queryUi('textarea') as HTMLTextAreaElement;
    expect(ta.value).toBe('my comment');
  });

  it('Enter submits trimmed value with mode and entryId', () => {
    popover.show({ anchor: null, initialValue: 'orig', mode: 'edit', entryId: 'e-42' });
    const ta = queryUi('textarea') as HTMLTextAreaElement;
    ta.value = '  updated  ';
    ta.focus();
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
    expect(onSubmit).toHaveBeenCalledWith('updated', { mode: 'edit', entryId: 'e-42' });
  });

  it('Shift+Enter does not submit', () => {
    popover.show({ anchor: null, mode: 'new' });
    const ta = queryUi('textarea') as HTMLTextAreaElement;
    ta.value = 'line1';
    ta.focus();
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, composed: true }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Escape cancels with ctx', () => {
    popover.show({ anchor: null, mode: 'edit', entryId: 'x' });
    const ta = queryUi('textarea') as HTMLTextAreaElement;
    ta.focus();
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    expect(onCancel).toHaveBeenCalledWith({ mode: 'edit', entryId: 'x' });
  });

  it('Enter with empty trimmed value does not submit', () => {
    popover.show({ anchor: null, mode: 'new' });
    const ta = queryUi('textarea') as HTMLTextAreaElement;
    ta.value = '   ';
    ta.focus();
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('isPopoverElement returns true for popover internals', () => {
    popover.show({ anchor: null, mode: 'new' });
    const ta = queryUi('textarea')!;
    expect(popover.isPopoverElement(ta)).toBe(true);
    expect(popover.isPopoverElement(document.body)).toBe(false);
  });

  const send = () => queryUi<HTMLButtonElement>('[data-grabby-send]')!;
  function type(value: string): void {
    const ta = queryUi<HTMLTextAreaElement>('textarea')!;
    ta.value = value;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('the send button is disabled while empty, and sends once there is text', () => {
    popover.show({ anchor: null, mode: 'new' });
    expect(send().disabled).toBe(true);
    type('   ');
    expect(send().disabled).toBe(true);
    type('Make it green');
    expect(send().disabled).toBe(false);
    send().click();
    expect(onSubmit).toHaveBeenCalledWith('Make it green', { mode: 'new', entryId: undefined });
  });

  it('shows the writer\'s avatar only once a name is known', () => {
    popover.show({ anchor: null, mode: 'new' });
    expect(queryUi('.grabby-avatar')).toBeNull();
    popover.show({ anchor: null, mode: 'new', writer: 'amina' });
    expect(queryUi('.grabby-avatar')!.textContent).toBe('A');
  });

  it('editing has Save and Cancel instead of the send button, and they keep their own keys', () => {
    popover.show({ anchor: null, initialValue: 'orig', mode: 'edit', entryId: 'e-1' });
    expect(send()).toBeNull();
    const cancel = queryUi<HTMLButtonElement>('[data-grabby-cancel]')!;
    cancel.focus();
    cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
    expect(onSubmit).not.toHaveBeenCalled();
    cancel.click();
    expect(onCancel).toHaveBeenCalledWith({ mode: 'edit', entryId: 'e-1' });
  });

  it('stays above the toolbar while that is open', () => {
    const bottom = window.innerHeight;
    const anchorBox = { left: 100, top: bottom - 40, right: 124, bottom: bottom - 16 };
    const top = () => {
      popover.show({ anchor: null, anchorBox, mode: 'new' });
      return parseFloat(queryUi('#__grabby-comment-popover__')!.style.top);
    };
    const free = top();
    document.documentElement.style.setProperty('--grabby-toast-bottom', '72px');
    const above = top();
    document.documentElement.style.removeProperty('--grabby-toast-bottom');
    expect([free, above]).toEqual([bottom - 12 - 48, bottom - 80 - 48]);
  });
});
