import { describe, expect, it } from 'vitest';
import {
  computerActionToDomAction,
  executeDomAction,
} from '../dom-executor.js';
import { extractInteractiveDomElements } from '../dom-extractor.js';
import { MockDocument, MockInputEvent, MockMouseEvent, MockPointerEvent } from './mock-dom.js';

describe('executeDomAction', () => {
  it('dispatches full PointerEvent + MouseEvent sequence on click, scrolls into view, and shows click ripple', async () => {
    const doc = new MockDocument({ url: 'https://app.example.com/tasks' });
    const offscreenBtn = doc.createElement('button', { x: 100, y: 1200, width: 140, height: 40 });
    offscreenBtn.setAttribute('id', 'launch-btn');
    offscreenBtn.textContent = 'Launch';
    doc.body.appendChild(offscreenBtn);

    const result = await executeDomAction(doc.asDocument(), {
      kind: 'click',
      selector: '#launch-btn',
      button: 'left',
    });

    expect(result.ok).toBe(true);
    expect(result.actionKind).toBe('click');
    expect(result.rippleShown).toBe(true);
    expect(result.cursorPosition).toEqual({ x: 170, y: 1220 });

    // Verified smooth scroll-into-view occurred for offscreen element
    expect(offscreenBtn.scrollIntoViewCalls).toHaveLength(1);
    expect(offscreenBtn.scrollIntoViewCalls[0]).toEqual({
      behavior: 'smooth',
      block: 'center',
      inline: 'center',
    });

    // Verified realistic pointer + mouse event ordering
    const eventTypes = offscreenBtn.dispatchedEvents.map((e) => e.type);
    expect(eventTypes).toEqual([
      'pointerover',
      'pointerenter',
      'mouseover',
      'mouseenter',
      'pointermove',
      'mousemove',
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'click',
    ]);
    expect(offscreenBtn.dispatchedEvents[6]).toBeInstanceOf(MockPointerEvent);
    expect(offscreenBtn.dispatchedEvents[10]).toBeInstanceOf(MockMouseEvent);

    // Verified click ripple element was injected and tagged as LibreDive overlay
    const ripples = doc.querySelectorAll('[data-libredive-ripple="true"]');
    expect(ripples).toHaveLength(1);
    expect(ripples[0]?.getAttribute('data-libredive-overlay')).toBe('true');
  });

  it('executes double_click with detail=2 and dblclick event plus double ripple', async () => {
    const doc = new MockDocument({ url: 'https://app.example.com/sheet' });
    const cell = doc.createElement('div', { x: 50, y: 50, width: 100, height: 30 });
    cell.setAttribute('id', 'cell-a1');
    cell.setAttribute('role', 'button');
    doc.body.appendChild(cell);

    const res = await executeDomAction(doc.asDocument(), {
      kind: 'double_click',
      selector: '#cell-a1',
      button: 'left',
    });

    expect(res.ok).toBe(true);
    const types = cell.dispatchedEvents.map((e) => e.type);
    expect(types.filter((t) => t === 'click')).toHaveLength(2);
    expect(types[types.length - 1]).toBe('dblclick');
    expect(doc.querySelectorAll('[data-libredive-ripple="true"]')).toHaveLength(2);
  });

  it('executes type action with focus, InputEvent, change, and Enter key sequence', async () => {
    const doc = new MockDocument({ url: 'https://app.example.com/search' });
    const searchInput = doc.createElement('input', { x: 40, y: 40, width: 300, height: 38 });
    searchInput.setAttribute('id', 'search-box');
    searchInput.setAttribute('type', 'search');
    searchInput.value = 'old';
    doc.body.appendChild(searchInput);

    // Extract first to stamp elementId and execute by elementId
    const extracted = extractInteractiveDomElements(doc.asDocument());
    const searchId = extracted.elements[0]?.id;
    expect(searchId).toBe(1);

    const res = await executeDomAction(doc.asDocument(), {
      kind: 'type',
      elementId: searchId,
      text: 'LibreDive MV3',
      clearFirst: true,
      pressEnter: true,
    });

    expect(res.ok).toBe(true);
    expect(searchInput.value).toBe('LibreDive MV3');
    expect(doc.activeElement).toBe(searchInput);

    const eventTypes = searchInput.dispatchedEvents.map((e) => e.type);
    expect(eventTypes).toContain('focus');
    expect(eventTypes).toContain('beforeinput');
    expect(eventTypes).toContain('input');
    expect(eventTypes).toContain('change');
    expect(eventTypes).toContain('keydown');
    expect(eventTypes).toContain('keyup');

    const inputEvt = searchInput.dispatchedEvents.find((e) => e.type === 'input');
    expect(inputEvt).toBeInstanceOf(MockInputEvent);
    expect((inputEvt as MockInputEvent).data).toBe('LibreDive MV3');
  });

  it('executes select_option by value, label, and index and dispatches input+change', async () => {
    const doc = new MockDocument({ url: 'https://app.example.com/settings' });
    const select = doc.createElement('select', { x: 20, y: 20, width: 180, height: 34 });
    select.setAttribute('id', 'region');

    const opt1 = doc.createElement('option');
    opt1.value = 'us-west';
    opt1.textContent = 'US West';
    const opt2 = doc.createElement('option');
    opt2.value = 'eu-central';
    opt2.textContent = 'Europe Central';
    const opt3 = doc.createElement('option');
    opt3.value = 'ap-east';
    opt3.textContent = 'Asia Pacific';
    select.appendChild(opt1);
    select.appendChild(opt2);
    select.appendChild(opt3);
    doc.body.appendChild(select);

    const byLabel = await executeDomAction(doc.asDocument(), {
      kind: 'select_option',
      selector: '#region',
      label: 'Europe Central',
    });
    expect(byLabel.ok).toBe(true);
    expect(select.value).toBe('eu-central');
    expect(opt2.selected).toBe(true);
    expect(opt1.selected).toBe(false);

    const byIndex = await executeDomAction(doc.asDocument(), {
      kind: 'select_option',
      selector: '#region',
      index: 2,
    });
    expect(byIndex.ok).toBe(true);
    expect(select.value).toBe('ap-east');
    expect(opt3.selected).toBe(true);
  });

  it('executes scroll and focus actions cleanly', async () => {
    const doc = new MockDocument({ url: 'https://app.example.com/feed' });
    const container = doc.createElement('div', { x: 0, y: 0, width: 600, height: 400 });
    container.setAttribute('id', 'feed-list');
    doc.body.appendChild(container);

    const scrollRes = await executeDomAction(doc.asDocument(), {
      kind: 'scroll',
      selector: '#feed-list',
      direction: 'down',
      amount: 320,
    });
    expect(scrollRes.ok).toBe(true);
    expect(container.scrollTop).toBe(320);

    const winScroll = await executeDomAction(doc.asDocument(), {
      kind: 'scroll',
      direction: 'down',
      amount: 150,
    });
    expect(winScroll.ok).toBe(true);
    expect(doc.defaultView.scrollY).toBe(150);

    const focusRes = await executeDomAction(doc.asDocument(), {
      kind: 'focus',
      selector: '#feed-list',
    });
    expect(focusRes.ok).toBe(true);
    expect(doc.activeElement).toBe(container);
  });

  it('refuses to execute any DOM action on blacked-out banking domains', async () => {
    const doc = new MockDocument({ url: 'https://online.wellsfargo.com/transfer' });
    const payBtn = doc.createElement('button', { x: 100, y: 100, width: 120, height: 40 });
    payBtn.setAttribute('id', 'wire-btn');
    payBtn.textContent = 'Send Wire';
    doc.body.appendChild(payBtn);

    const res = await executeDomAction(doc.asDocument(), {
      kind: 'click',
      selector: '#wire-btn',
      button: 'left',
    });

    expect(res.ok).toBe(false);
    expect(res.error).toContain('Privacy Blackout Shield');
    expect(payBtn.dispatchedEvents).toHaveLength(0);
  });

  it('maps @libredive/shared ComputerAction into DomAction cleanly', () => {
    expect(
      computerActionToDomAction({ kind: 'click', button: 'left', clicks: 2, elementId: 4 }),
    ).toEqual({
      kind: 'double_click',
      button: 'left',
      elementId: 4,
      x: undefined,
      y: undefined,
      modifiers: undefined,
      intent: undefined,
    });

    expect(
      computerActionToDomAction({ kind: 'type', text: 'hello', pressEnter: true }),
    ).toEqual({
      kind: 'type',
      text: 'hello',
      clearFirst: false,
      pressEnter: true,
      intent: undefined,
    });

    expect(computerActionToDomAction({ kind: 'screenshot' })).toBeNull();
  });

  it('blocks typing/clicking into password, camelCase CVV, and obfuscated sensitive fields by default (P1-BRIDGE-2)', async () => {
    const doc = new MockDocument({ url: 'https://shop.example.com/checkout' });

    const pwd = doc.createElement('input', { x: 20, y: 20, width: 200, height: 34 });
    pwd.setAttribute('id', 'acct-pwd');
    pwd.setAttribute('type', 'password');
    doc.body.appendChild(pwd);

    const cvv = doc.createElement('input', { x: 20, y: 70, width: 100, height: 34 });
    cvv.setAttribute('id', 'cvv-box');
    cvv.setAttribute('name', 'cardCvv');
    doc.body.appendChild(cvv);

    const zwLabel = doc.createElement('label', { x: 20, y: 110, width: 100, height: 18 });
    zwLabel.setAttribute('for', 'secret-box');
    zwLabel.textContent = 'P\u200Bassword';
    doc.body.appendChild(zwLabel);

    const labelledSecret = doc.createElement('input', { x: 20, y: 130, width: 200, height: 34 });
    labelledSecret.setAttribute('id', 'secret-box');
    doc.body.appendChild(labelledSecret);

    const r1 = await executeDomAction(doc.asDocument(), {
      kind: 'type',
      selector: '#acct-pwd',
      text: 'hunter2',
      clearFirst: false,
      pressEnter: false,
    });
    expect(r1.ok).toBe(false);
    expect(r1.error).toContain('Blocked action on sensitive field');
    expect(pwd.value).toBe('');

    const r2 = await executeDomAction(doc.asDocument(), {
      kind: 'click',
      selector: '#cvv-box',
      button: 'left',
    });
    expect(r2.ok).toBe(false);
    expect(r2.error).toContain('cvv-pattern');

    const r3 = await executeDomAction(doc.asDocument(), {
      kind: 'type',
      selector: '#secret-box',
      text: 'secret',
      clearFirst: false,
      pressEnter: false,
    });
    expect(r3.ok).toBe(false);
    expect(r3.error).toContain('password-input');
    expect(labelledSecret.value).toBe('');
  });
});
