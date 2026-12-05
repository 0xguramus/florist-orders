// Role-based access, enforced on the server for EVERY /api request (functions/_middleware.js calls authorize()).
// Deny by default: a method + path that matches no rule is refused for all roles.
//
//   'any' — allowed on any record        'own' — allowed only on records the user created (handler checks created_by)
//   missing role → 403
//
//   owner   everything, including staff management (/api/users)
//   manager everything except staff management
//   florist create/edit orders, write-offs, media; add flowers; delete only records they created themselves
//   courier sees only orders that are ready/shipped and may move them to shipped/delivered (PATCH, checked in _lib/orders.js); no write-offs, media, summary
export const ROLES = ['owner', 'manager', 'florist', 'courier'];
export const SHOPS = ['mono', 'friends', 'both'];

const ALL = { owner: 'any', manager: 'any', florist: 'any', courier: 'any' };
const WORK = { owner: 'any', manager: 'any', florist: 'any' };       // everyone except courier
const MGR = { owner: 'any', manager: 'any' };
const DEL = { owner: 'any', manager: 'any', florist: 'own' };         // delete: florist only their own
const OWNER = { owner: 'any' };

const RULES = [
  ['GET', /^\/api\/me$/, ALL],
  ['POST', /^\/api\/me\/password$/, ALL],
  ['GET', /^\/api\/bootstrap$/, ALL],                                  // the handler leaves out write-offs for couriers

  ['GET', /^\/api\/flowers$/, ALL],
  ['POST', /^\/api\/flowers$/, WORK],
  ['PUT', /^\/api\/flowers\/[^/]+$/, MGR],
  ['DELETE', /^\/api\/flowers\/[^/]+$/, MGR],

  ['GET', /^\/api\/orders(\/[^/]+)?$/, ALL],
  ['POST', /^\/api\/orders$/, WORK],
  ['PUT', /^\/api\/orders\/[^/]+$/, WORK],
  ['DELETE', /^\/api\/orders\/[^/]+$/, DEL],
  ['PATCH', /^\/api\/orders\/[^/]+$/, ALL],                             // სტატუსი/შემსრულებელი; კურიერისთვის დამატებით შეზღუდულია handler-ში (orders.js)
  ['GET', /^\/api\/orders\/[^/]+\/history$/, ALL],

  ['GET', /^\/api\/writeoffs(\/[^/]+)?$/, WORK],
  ['POST', /^\/api\/writeoffs$/, WORK],
  ['PUT', /^\/api\/writeoffs\/[^/]+$/, WORK],
  ['DELETE', /^\/api\/writeoffs\/[^/]+$/, DEL],

  ['GET', /^\/api\/media$/, WORK],
  ['POST', /^\/api\/media$/, WORK],
  ['GET', /^\/api\/media\/[^/]+\/(file|thumb)$/, WORK],
  ['PUT', /^\/api\/media\/[^/]+\/thumb$/, WORK],
  ['PATCH', /^\/api\/media\/[^/]+$/, WORK],
  ['DELETE', /^\/api\/media\/[^/]+$/, DEL],
  ['POST', /^\/api\/media\/multipart$/, WORK],
  ['PUT', /^\/api\/media\/multipart\/[^/]+$/, WORK],
  ['POST', /^\/api\/media\/multipart\/[^/]+$/, WORK],
  ['DELETE', /^\/api\/media\/multipart\/[^/]+$/, WORK],

  ['GET', /^\/api\/users$/, OWNER],
  ['POST', /^\/api\/users$/, OWNER],
  ['PUT', /^\/api\/users\/[^/]+$/, OWNER],
  ['DELETE', /^\/api\/users\/[^/]+$/, OWNER],
];

// → 'any' | 'own' | null (forbidden). HEAD is treated as GET.
export function authorize(method, path, role) {
  const m = method === 'HEAD' ? 'GET' : method;
  for (const [rm, re, perms] of RULES) if (rm === m && re.test(path)) return perms[role] || null;
  return null;
}

// What the UI may show; the server stays the authority.
export const caps = role => ({
  manageUsers: role === 'owner',
  write: role !== 'courier',                 // create/edit orders, write-offs, media
  deleteAny: role === 'owner' || role === 'manager',
  deleteOwn: role !== 'courier',
  manageFlowers: role === 'owner' || role === 'manager',
  writeoffs: role !== 'courier',
  media: role !== 'courier',
});
