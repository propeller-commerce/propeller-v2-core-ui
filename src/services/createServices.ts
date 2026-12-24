import {
  GraphQLClient,
  ProductService,
  CartService,
  UserService,
  CategoryService,
  OrderService,
  PayMethodService,
  LoginService,
  AddressService,
  CompanyService,
  CrossupsellService,
  BundleService,
  FavoriteListService,
  PurchaseAuthorizationConfigService,
  ClusterService,
  OrderlistService,
} from '@propeller-commerce/propeller-sdk-v2';

/**
 * The single SDK seam for the whole package suite.
 *
 * Pre-extraction every composable / component did `new XxxService(graphqlClient)`
 * inline (48+ sites), each re-importing a module-level client. That coupled
 * 55 files directly to the SDK with zero reuse AND baked in a hardcoded
 * URL / env-var convention.
 *
 * This module is transport-agnostic:
 *  - The consumer constructs the `GraphQLClient` (with its own endpoint,
 *    headers, timeout, auth resolver).
 *  - The consumer calls `createServices(client)` to build a `Services`
 *    bundle keyed to that client.
 *  - The consumer hands both into the framework provider.
 *  - Composables/hooks read `services` and never touch the SDK constructor.
 *
 * Memoization (per client via WeakMap) is safe: `GraphQLClient` mutates
 * its own config in place via `updateConfig` and reads `this.config.headers`
 * at request time, so a cached service instance still picks up auth header
 * changes after login/logout. Per-client keying means multi-tenant /
 * alternative clients each get their own set.
 */
export interface Services {
  product: ProductService;
  cart: CartService;
  user: UserService;
  category: CategoryService;
  order: OrderService;
  payMethod: PayMethodService;
  login: LoginService;
  address: AddressService;
  company: CompanyService;
  crossupsell: CrossupsellService;
  bundle: BundleService;
  favoriteList: FavoriteListService;
  purchaseAuthConfig: PurchaseAuthorizationConfigService;
  cluster: ClusterService;
  orderlist: OrderlistService;
}

const servicesByClient = new WeakMap<GraphQLClient, Services>();

// One queue for the page, not per client: Vue can hand components the same client in different wrappers.
let lastCartCall: Promise<unknown> = Promise.resolve();
let cartWrites = 0;

/**
 * The cart service with its calls one after the other, reads included: the API refuses a write to a
 * cart while another one is running (CART_CONCURRENT_WRITE_ERROR). A failed call doesn't hold up the
 * next. Identical `getCart` calls that are still waiting share one request, because every mounted
 * cart component may ask for the same cart.
 * ponytail: per page, so two browser tabs can still collide; navigator.locks if that matters.
 */
function oneAtATime(cart: CartService): CartService {
  const waitingReads = new Map<string, Promise<unknown>>();
  return new Proxy(cart, {
    get(target, name) {
      const method = Reflect.get(target, name);
      if (typeof method !== 'function') return method;
      return (...args: unknown[]) => {
        // A read asked for after a write has to see that write, so it never joins an earlier read.
        const read = name === 'getCart' ? `${cartWrites} ${JSON.stringify(args)}` : null;
        if (read === null) cartWrites++;
        else if (waitingReads.has(read)) return waitingReads.get(read);
        const call = lastCartCall.then(() => {
          if (read !== null) waitingReads.delete(read);
          return method.apply(target, args);
        });
        lastCartCall = call.catch(() => undefined);
        if (read !== null) waitingReads.set(read, call);
        return call;
      };
    },
  });
}

/**
 * Build (or retrieve cached) `Services` for a given `GraphQLClient`.
 *
 * Consumers call this once at app startup, alongside `new GraphQLClient(...)`,
 * and pass the result into the framework provider.
 */
export function createServices(client: GraphQLClient): Services {
  const cached = servicesByClient.get(client);
  if (cached) return cached;

  const cart = new CartService(client);
  const services: Services = {
    product: new ProductService(client),
    // Only in the browser: a client on a server can be shared by visitors, who would wait for each other.
    cart: 'window' in globalThis ? oneAtATime(cart) : cart,
    user: new UserService(client),
    category: new CategoryService(client),
    order: new OrderService(client),
    payMethod: new PayMethodService(client),
    login: new LoginService(client),
    address: new AddressService(client),
    company: new CompanyService(client),
    crossupsell: new CrossupsellService(client),
    bundle: new BundleService(client),
    favoriteList: new FavoriteListService(client),
    purchaseAuthConfig: new PurchaseAuthorizationConfigService(client),
    cluster: new ClusterService(client),
    orderlist: new OrderlistService(client),
  };
  servicesByClient.set(client, services);
  return services;
}
