import { describe, it, expect, vi, afterEach } from 'vitest';
import { CartService, GraphQLClient } from '@propeller-commerce/propeller-sdk-v2';
import { createServices, type Services } from '../createServices';

/**
 * `createServices` is a pure factory: it wraps a GraphQLClient in a typed
 * bundle of SDK service instances and memoizes the result per client via a
 * WeakMap. Constructing a GraphQLClient with a dummy endpoint makes no
 * network call, so this is fully unit-testable.
 */
function makeClient(): GraphQLClient {
  return new GraphQLClient({ endpoint: 'http://test.local/graphql', apiKey: '' });
}

const EXPECTED_SERVICE_KEYS: (keyof Services)[] = [
  'product',
  'cart',
  'user',
  'category',
  'order',
  'payMethod',
  'login',
  'address',
  'company',
  'crossupsell',
  'bundle',
  'favoriteList',
  'purchaseAuthConfig',
  'cluster',
  'orderlist',
];

describe('createServices', () => {
  it('returns a bundle with every expected service key', () => {
    const services = createServices(makeClient());
    for (const key of EXPECTED_SERVICE_KEYS) {
      expect(services[key], `missing service: ${key}`).toBeDefined();
    }
  });

  it('returns exactly the expected set of keys (no extras, no gaps)', () => {
    const services = createServices(makeClient());
    expect(Object.keys(services).sort()).toEqual([...EXPECTED_SERVICE_KEYS].sort());
  });

  it('every service entry is an object instance', () => {
    const services = createServices(makeClient());
    for (const key of EXPECTED_SERVICE_KEYS) {
      expect(typeof services[key]).toBe('object');
      expect(services[key]).not.toBeNull();
    }
  });

  it('memoizes per client — same client returns the identical bundle', () => {
    const client = makeClient();
    const first = createServices(client);
    const second = createServices(client);
    expect(second).toBe(first);
  });

  it('memoizes per client — service instances are reused, not rebuilt', () => {
    const client = makeClient();
    const first = createServices(client);
    const second = createServices(client);
    expect(second.cart).toBe(first.cart);
    expect(second.product).toBe(first.product);
  });

  it('a different client gets its own distinct bundle', () => {
    const a = createServices(makeClient());
    const b = createServices(makeClient());
    expect(b).not.toBe(a);
    expect(b.cart).not.toBe(a.cart);
  });
});

describe('createServices().cart calls', () => {
  /** Every cart call logs its start and end, takes a few ms, and fails for the cart id 'bad'. */
  function slowCart() {
    const log: string[] = [];
    const slow = (name: string) => async ({ id, cartId }: { id?: string; cartId?: string }) => {
      const label = `${name} ${id ?? cartId}`;
      log.push(`> ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      log.push(`< ${label}`);
      if (id === 'bad') throw new Error('refused');
      return { cartId: id ?? cartId } as never;
    };
    vi.spyOn(CartService.prototype, 'getCart').mockImplementation(slow('read') as never);
    vi.spyOn(CartService.prototype, 'updateCart').mockImplementation(slow('write') as never);
    return log;
  }
  const write = (cart: CartService, id: string) => cart.updateCart({ id } as never);
  const read = (cart: CartService, cartId: string) => cart.getCart({ cartId } as never);

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('run one after the other in the browser, also after a failed one', async () => {
    vi.stubGlobal('window', {});
    const log = slowCart();
    const { cart } = createServices(makeClient());
    const results = await Promise.allSettled([write(cart, 'a'), write(cart, 'bad'), read(cart, 'a'), write(cart, 'b')]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
    expect(log).toEqual([
      '> write a', '< write a', '> write bad', '< write bad', '> read a', '< read a', '> write b', '< write b',
    ]);
  });

  it('share one request between identical reads that still wait, never across a write', async () => {
    vi.stubGlobal('window', {});
    const log = slowCart();
    const { cart } = createServices(makeClient());
    await Promise.all([read(cart, 'a'), read(cart, 'a'), read(cart, 'b'), write(cart, 'a'), read(cart, 'a')]);
    expect(log.filter((l) => l.startsWith('>'))).toEqual(['> read a', '> read b', '> write a', '> read a']);
  });

  it('a read asked for while the same read runs gets its own, fresh request', async () => {
    vi.stubGlobal('window', {});
    const log = slowCart();
    const { cart } = createServices(makeClient());
    const first = read(cart, 'a');
    await null; // the first read has started
    expect(log).toEqual(['> read a']);
    await Promise.all([first, read(cart, 'a')]);
    expect(log).toEqual(['> read a', '< read a', '> read a', '< read a']);
  });

  it('of different clients wait for each other too', async () => {
    vi.stubGlobal('window', {});
    const log = slowCart();
    await Promise.all([write(createServices(makeClient()).cart, 'a'), write(createServices(makeClient()).cart, 'b')]);
    expect(log).toEqual(['> write a', '< write a', '> write b', '< write b']);
  });

  it('are not queued on a server, where visitors can share a client', async () => {
    const log = slowCart();
    const { cart } = createServices(makeClient());
    await Promise.all([write(cart, 'a'), write(cart, 'b')]);
    expect(log.slice(0, 2)).toEqual(['> write a', '> write b']);
  });
});
