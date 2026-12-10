import { describe, expect, it, mock } from 'bun:test';
import { createEvents } from '../src/events';
import { recordReported } from './helpers/reported';

describe('createEvents', () => {
  it('handler receives the payload when the matching event is emitted', () => {
    const events = createEvents();
    const handler = mock();
    events.onUpgrade(handler);
    events.emitUpgrade({ from: 'a/x', to: 'a/y' });
    expect(handler).toHaveBeenCalledWith({ from: 'a/x', to: 'a/y' });
  });

  it('multiple handlers on the same event all fire', () => {
    const events = createEvents();
    const h1 = mock();
    const h2 = mock();
    events.onAttempt(h1);
    events.onAttempt(h2);
    events.emitAttempt({ id: 'a/x', ok: true });
    expect(h1).toHaveBeenCalledTimes(1);
    expect(h2).toHaveBeenCalledTimes(1);
  });

  it('unsubscribe stops further deliveries to that handler only', () => {
    const events = createEvents();
    const h1 = mock();
    const h2 = mock();
    const off = events.onUpgrade(h1);
    events.onUpgrade(h2);
    off();
    events.emitUpgrade({ from: 'a/x', to: 'a/y' });
    expect(h1).not.toHaveBeenCalled();
    expect(h2).toHaveBeenCalledTimes(1);
  });

  it('events are isolated per name', () => {
    const events = createEvents();
    const onUpgrade = mock();
    const onAttempt = mock();
    events.onUpgrade(onUpgrade);
    events.onAttempt(onAttempt);
    events.emitUpgrade({ from: 'a/x', to: 'a/y' });
    expect(onUpgrade).toHaveBeenCalledTimes(1);
    expect(onAttempt).not.toHaveBeenCalled();
  });

  it('emit with no subscribers does not throw', () => {
    const events = createEvents();
    expect(() => events.emitUpgrade({ from: 'a/x', to: 'a/y' })).not.toThrow();
  });

  it('a throwing handler does not block other handlers from running, and its error is reported', () => {
    const events = createEvents();
    const boom = new Error('boom');
    const h1 = () => {
      throw boom;
    };
    const h2 = mock();
    events.onAttempt(h1);
    events.onAttempt(h2);
    const reported = recordReported();
    try {
      expect(() => events.emitAttempt({ id: 'a/x', ok: true })).not.toThrow();
      expect(reported.errors).toEqual([boom]);
    } finally {
      reported.restore();
    }
    expect(h2).toHaveBeenCalledTimes(1);
  });

  it('attempt event payload supports an optional error field', () => {
    const events = createEvents();
    const handler = mock();
    events.onAttempt(handler);
    const cause = new Error('rate limit');
    events.emitAttempt({ id: 'a/x', ok: false, error: cause });
    expect(handler).toHaveBeenCalledWith({ id: 'a/x', ok: false, error: cause });
  });
});
