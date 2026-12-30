// The page's server-backed BakeryService client. The browser keeps a display
// mirror; the Node host owns each session's cart/order state and audit writes.
import { RemoteBakeryClient } from "./remote-bakery-client.js";

export const bakery = new RemoteBakeryClient();
export const store = bakery.store;
