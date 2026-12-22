// Role-based access, enforced on the server for EVERY /api request (functions/_middleware.js calls authorize()).
// Deny by default: a method + path that matches no rule is refused for all roles.
//
//   'any' — allowed on any record        'own' — allowed only on records the user created (handler checks created_by)
//   missing role → 403
//
//   owner   everything, including staff management (/api/users)
//   manager everything except staff management
//   florist create/edit orders, write-offs, media; add flowers; delete only records they created themselves
//   tasks   everyone sees all tasks and comments; owner/manager create/assign/edit/delete anything; florist/courier create for themselves, change status of their own or unassigned-in-their-shop tasks, delete only their own
//   checklists  everybody sees (and ticks) the checklists whose roles + shop fit them; owner/manager see all, and only they manage templates and history
//   chat    everyone; channel/thread visibility is checked in _lib/chat.js
//   notifications  everyone, own only (handlers filter by user_id)
//   activity       owner/manager: the team's day log
//   automations    owner/manager: when-then rules for orders
//   courier sees only orders that are ready/shipped and may move them to shipped/delivered (PATCH, checked in _lib/orders.js); no write-offs, media, summary
export const ROLES = ['owner', 'manager', 'florist', 'courier'];
// მაღაზია ერთია. ბაზის სვეტებს (shop) ძველი მნიშვნელობები რჩება: ცვლასა და ჩეკლისტს SHOP ეწერება, თანამშრომელსა და შაბლონს — 'both'.
export const SHOP = 'mono';

const ALL = { owner: 'any', manager: 'any', florist: 'any', courier: 'any' };
const WORK = { owner: 'any', manager: 'any', florist: 'any' };       // everyone except courier
const MGR = { owner: 'any', manager: 'any' };
const DEL = { owner: 'any', manager: 'any', florist: 'own' };         // delete: florist only their own
const OWNER = { owner: 'any' };
const DELT = { owner: 'any', manager: 'any', florist: 'own', courier: 'own' };   // დავალების წაშლა: ყველა თავისას, მენეჯერი/მფლობელი ყველას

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

  // დავალებები: ყველა თანამშრომელი ხედავს; დანარჩენ შეზღუდვებს (ვის რა შეუძლია) handler-ები ამოწმებენ _lib/tasks.js-ით
  ['GET', /^\/api\/tasks$/, ALL],
  ['POST', /^\/api\/tasks$/, ALL],
  ['GET', /^\/api\/tasks\/[^/]+$/, ALL],
  ['PUT', /^\/api\/tasks\/[^/]+$/, ALL],
  ['PATCH', /^\/api\/tasks\/[^/]+$/, ALL],
  ['DELETE', /^\/api\/tasks\/[^/]+$/, DELT],
  ['POST', /^\/api\/tasks\/[^/]+\/comments$/, ALL],
  ['DELETE', /^\/api\/tasks\/[^/]+\/comments\/[^/]+$/, ALL],
  ['POST', /^\/api\/tasks\/[^/]+\/photos$/, ALL],
  ['GET', /^\/api\/tasks\/[^/]+\/photos\/[^/]+$/, ALL],
  ['DELETE', /^\/api\/tasks\/[^/]+\/photos\/[^/]+$/, ALL],

  // ჩეკლისტები: ყველა ხედავს და ნიშნავს (handler-ები ამოწმებენ როლებსა და მაღაზიას, _lib/checklists.js); შაბლონები და ისტორია — მხოლოდ მფლობელი/მენეჯერი
  ['GET', /^\/api\/checklists$/, ALL],
  ['GET', /^\/api\/checklists\/history$/, MGR],
  ['GET', /^\/api\/checklists\/runs\/[^/]+$/, ALL],
  ['PATCH', /^\/api\/checklists\/items\/[^/]+$/, ALL],
  ['POST', /^\/api\/checklists\/items\/[^/]+\/photos$/, ALL],
  ['GET', /^\/api\/checklists\/items\/[^/]+\/photos\/[^/]+$/, ALL],
  ['DELETE', /^\/api\/checklists\/items\/[^/]+\/photos\/[^/]+$/, ALL],
  ['GET', /^\/api\/checklists\/templates$/, MGR],
  ['POST', /^\/api\/checklists\/templates$/, MGR],
  ['PUT', /^\/api\/checklists\/templates\/[^/]+$/, MGR],
  ['DELETE', /^\/api\/checklists\/templates\/[^/]+$/, MGR],

  // გუნდის ჩატი: ყველა თანამშრომელი; ვის რომელი არხი/შეკვეთის საუბარი ჩანს, ამოწმებს _lib/chat.js (კურიერი — მხოლოდ მზა/გზაში მყოფი შეკვეთები)
  ['GET', /^\/api\/chat$/, ALL],
  ['POST', /^\/api\/chat\/read$/, ALL],
  ['GET', /^\/api\/chat\/messages$/, ALL],
  ['POST', /^\/api\/chat\/messages$/, ALL],
  ['PATCH', /^\/api\/chat\/messages\/[^/]+$/, ALL],
  ['DELETE', /^\/api\/chat\/messages\/[^/]+$/, ALL],
  ['POST', /^\/api\/chat\/messages\/[^/]+\/photos$/, ALL],
  ['GET', /^\/api\/chat\/messages\/[^/]+\/photos\/[^/]+$/, ALL],

  // შეტყობინებები (ზარი): ყველა მხოლოდ საკუთარს ხედავს და ნიშნავს (handler ფილტრავს user_id-ით)
  ['GET', /^\/api\/notifications$/, ALL],
  ['POST', /^\/api\/notifications\/read$/, ALL],

  // ავტომატიზაციები („როცა … → მაშინ …“ წესები) — მხოლოდ მფლობელი/მენეჯერი
  ['GET', /^\/api\/automations$/, MGR],
  ['POST', /^\/api\/automations$/, MGR],
  ['PUT', /^\/api\/automations\/[^/]+$/, MGR],
  ['DELETE', /^\/api\/automations\/[^/]+$/, MGR],

  // აქტივობის ჟურნალი (ვინ რა გააკეთა დღის განმავლობაში) — მხოლოდ მფლობელი/მენეჯერი
  ['GET', /^\/api\/activity$/, MGR],

  // დღის მიმოხილვა — მხოლოდ მფლობელი/მენეჯერი
  ['GET', /^\/api\/dashboard$/, MGR],

  // ცვლები: ყველა ხედავს მთელ განრიგს; შექმნა/შეცვლა/წაშლა და მზა ცვლები — მხოლოდ მფლობელი/მენეჯერი
  ['GET', /^\/api\/shifts$/, ALL],
  ['POST', /^\/api\/shifts$/, MGR],
  ['POST', /^\/api\/shifts\/repeat$/, MGR],
  ['POST', /^\/api\/shifts\/copy-week$/, MGR],
  ['GET', /^\/api\/shifts\/presets$/, ALL],
  ['POST', /^\/api\/shifts\/presets$/, MGR],
  ['PUT', /^\/api\/shifts\/presets\/[^/]+$/, MGR],
  ['DELETE', /^\/api\/shifts\/presets\/[^/]+$/, MGR],
  ['PUT', /^\/api\/shifts\/[^/]+$/, MGR],
  ['DELETE', /^\/api\/shifts\/[^/]+$/, MGR],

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

  // სარეზერვო ასლები — მხოლოდ მფლობელი (ასლში მთელი ბაზაა)
  ['GET', /^\/api\/backups$/, OWNER],
  ['POST', /^\/api\/backups$/, OWNER],
  ['GET', /^\/api\/backups\/file$/, OWNER],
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
