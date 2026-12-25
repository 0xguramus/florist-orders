// Role-based access, enforced on the server for EVERY /api request (functions/_middleware.js calls authorize()).
// Deny by default: a method + path that matches no rule is refused for all roles.
//
//   'any' — allowed on any record        'own' — allowed only on the user's own records (handler checks: created_by; for shifts, whose shift it is)
//   missing role → 403
//
//   owner   everything, including staff management (/api/users)
//   florist sales, write-offs, media; add flowers; delete only records they created themselves
//   tasks   everyone sees all tasks and comments; owner creates/assigns/edits/deletes anything; florist creates for themselves or for the owner, changes status of their own or unassigned tasks, deletes only their own
//   checklists  florists see and tick the ones meant for florists; the owner sees all and manages templates and history
//   shifts  everyone sees the schedule; florist adds, edits and deletes only their own shifts; owner manages everyone's, plus copy-week and presets
//   points  a florist sees only their own points and adds bouquet photos; the owner sees everyone's, takes points back, approves the month
//   chat    everyone
//   notifications  everyone, own only (handlers filter by user_id)
//   activity, automations, dashboard   owner
// The users table's CHECK still allows the retired roles „manager“ and „courier“; they match no rule here, so such an account could do nothing.
export const ROLES = ['owner', 'florist'];

const ALL = { owner: 'any', florist: 'any' };
const OWNER = { owner: 'any' };
const OWN = { owner: 'any', florist: 'own' };
const DEL = OWN;                                      // delete: a florist only their own

const RULES = [
  ['GET', /^\/api\/me$/, ALL],
  ['POST', /^\/api\/me\/password$/, ALL],
  ['GET', /^\/api\/bootstrap$/, ALL],

  ['GET', /^\/api\/flowers$/, ALL],
  ['GET', /^\/api\/stock$/, ALL],                                      // FlowApp-ის მარაგი: მხოლოდ სახელი და რაოდენობა
  ['POST', /^\/api\/flowers$/, ALL],
  ['PUT', /^\/api\/flowers\/[^/]+$/, OWNER],
  ['DELETE', /^\/api\/flowers\/[^/]+$/, OWNER],

  ['GET', /^\/api\/orders(\/[^/]+)?$/, ALL],
  ['POST', /^\/api\/orders$/, ALL],
  ['PUT', /^\/api\/orders\/[^/]+$/, ALL],
  ['DELETE', /^\/api\/orders\/[^/]+$/, DEL],
  ['PATCH', /^\/api\/orders\/[^/]+$/, ALL],                             // სტატუსი, გადახდა
  ['GET', /^\/api\/orders\/[^/]+\/history$/, ALL],

  // დავალებები: ყველა თანამშრომელი ხედავს; დანარჩენ შეზღუდვებს (ვის რა შეუძლია) handler-ები ამოწმებენ _lib/tasks.js-ით
  ['GET', /^\/api\/tasks$/, ALL],
  ['POST', /^\/api\/tasks$/, ALL],
  ['GET', /^\/api\/tasks\/[^/]+$/, ALL],
  ['PUT', /^\/api\/tasks\/[^/]+$/, ALL],
  ['PATCH', /^\/api\/tasks\/[^/]+$/, ALL],
  ['DELETE', /^\/api\/tasks\/[^/]+$/, DEL],
  ['POST', /^\/api\/tasks\/[^/]+\/comments$/, ALL],
  ['DELETE', /^\/api\/tasks\/[^/]+\/comments\/[^/]+$/, ALL],
  ['POST', /^\/api\/tasks\/[^/]+\/photos$/, ALL],
  ['GET', /^\/api\/tasks\/[^/]+\/photos\/[^/]+$/, ALL],
  ['DELETE', /^\/api\/tasks\/[^/]+\/photos\/[^/]+$/, ALL],

  // ჩეკლისტები: ყველა ხედავს და ნიშნავს (handler-ები ამოწმებენ როლს, _lib/checklists.js); შაბლონები და ისტორია — მხოლოდ მფლობელი
  ['GET', /^\/api\/checklists$/, ALL],
  ['GET', /^\/api\/checklists\/history$/, OWNER],
  ['GET', /^\/api\/checklists\/runs\/[^/]+$/, ALL],
  ['PATCH', /^\/api\/checklists\/items\/[^/]+$/, ALL],
  ['POST', /^\/api\/checklists\/items\/[^/]+\/photos$/, ALL],
  ['GET', /^\/api\/checklists\/items\/[^/]+\/photos\/[^/]+$/, ALL],
  ['DELETE', /^\/api\/checklists\/items\/[^/]+\/photos\/[^/]+$/, ALL],
  ['GET', /^\/api\/checklists\/templates$/, OWNER],
  ['POST', /^\/api\/checklists\/templates$/, OWNER],
  ['PUT', /^\/api\/checklists\/templates\/[^/]+$/, OWNER],
  ['DELETE', /^\/api\/checklists\/templates\/[^/]+$/, OWNER],

  // ქულები: ფლორისტი მხოლოდ საკუთარს ხედავს და თაიგულის ფოტოს ამატებს (handler-ები ამოწმებენ scope-ს); დანარჩენი — მფლობელი
  ['GET', /^\/api\/points$/, OWN],
  ['POST', /^\/api\/points\/photos$/, { florist: 'own' }],
  ['GET', /^\/api\/points\/photos\/[^/]+$/, OWN],
  ['DELETE', /^\/api\/points\/photos\/[^/]+$/, { florist: 'own' }],
  ['PUT', /^\/api\/points\/settings$/, OWNER],
  ['POST', /^\/api\/points\/marks$/, OWNER],
  ['DELETE', /^\/api\/points\/marks\/[^/]+$/, OWNER],
  ['POST', /^\/api\/points\/months$/, OWNER],
  ['DELETE', /^\/api\/points\/months\/[^/]+$/, OWNER],

  // გუნდის ჩატი: ყველა თანამშრომელი
  ['GET', /^\/api\/chat$/, ALL],
  ['POST', /^\/api\/chat\/read$/, ALL],
  ['GET', /^\/api\/chat\/messages$/, ALL],
  ['POST', /^\/api\/chat\/messages$/, ALL],
  ['PATCH', /^\/api\/chat\/messages\/[^/]+$/, ALL],
  ['DELETE', /^\/api\/chat\/messages\/[^/]+$/, ALL],
  ['POST', /^\/api\/chat\/messages\/[^/]+\/photos$/, ALL],
  ['PUT', /^\/api\/chat\/messages\/[^/]+\/heart$/, ALL],
  ['GET', /^\/api\/chat\/messages\/[^/]+\/photos\/[^/]+$/, ALL],

  // შეტყობინებები (ზარი): ყველა მხოლოდ საკუთარს ხედავს და ნიშნავს (handler ფილტრავს user_id-ით)
  ['GET', /^\/api\/notifications$/, ALL],
  ['POST', /^\/api\/notifications\/read$/, ALL],
  ['GET', /^\/api\/push$/, ALL],                                       // ამ მოწყობილობის ჩართვა/გამორთვა
  ['POST', /^\/api\/push$/, ALL],
  ['DELETE', /^\/api\/push$/, ALL],

  // ავტომატიზაციები („როცა … → მაშინ …“ წესები) — მხოლოდ მფლობელი
  ['GET', /^\/api\/automations$/, OWNER],
  ['POST', /^\/api\/automations$/, OWNER],
  ['PUT', /^\/api\/automations\/[^/]+$/, OWNER],
  ['DELETE', /^\/api\/automations\/[^/]+$/, OWNER],

  // აქტივობის ჟურნალი (ვინ რა გააკეთა დღის განმავლობაში) — მხოლოდ მფლობელი
  ['GET', /^\/api\/activity$/, OWNER],

  // დღის მიმოხილვა — მხოლოდ მფლობელი
  ['GET', /^\/api\/dashboard$/, OWNER],

  // ცვლები: ყველა ხედავს მთელ განრიგს; ფლორისტი მხოლოდ საკუთარ ცვლას წერს, ცვლის და შლის (handler ამოწმებს user_id-ს); კვირის კოპირება და მზა ცვლები — მხოლოდ მფლობელი
  ['GET', /^\/api\/shifts$/, ALL],
  ['POST', /^\/api\/shifts$/, OWN],
  ['POST', /^\/api\/shifts\/repeat$/, OWN],
  ['POST', /^\/api\/shifts\/copy-week$/, OWNER],
  ['GET', /^\/api\/shifts\/presets$/, ALL],
  ['POST', /^\/api\/shifts\/presets$/, OWNER],
  ['PUT', /^\/api\/shifts\/presets\/[^/]+$/, OWNER],
  ['DELETE', /^\/api\/shifts\/presets\/[^/]+$/, OWNER],
  ['PUT', /^\/api\/shifts\/[^/]+$/, OWN],
  ['DELETE', /^\/api\/shifts\/[^/]+$/, OWN],

  ['GET', /^\/api\/writeoffs(\/[^/]+)?$/, ALL],
  ['POST', /^\/api\/writeoffs$/, ALL],
  ['PUT', /^\/api\/writeoffs\/[^/]+$/, ALL],
  ['DELETE', /^\/api\/writeoffs\/[^/]+$/, DEL],

  ['GET', /^\/api\/media$/, ALL],
  ['POST', /^\/api\/media$/, ALL],
  ['GET', /^\/api\/media\/[^/]+\/(file|thumb)$/, ALL],
  ['PUT', /^\/api\/media\/[^/]+\/thumb$/, ALL],
  ['PATCH', /^\/api\/media\/[^/]+$/, ALL],
  ['DELETE', /^\/api\/media\/[^/]+$/, DEL],
  ['POST', /^\/api\/media\/multipart$/, ALL],
  ['PUT', /^\/api\/media\/multipart\/[^/]+$/, ALL],
  ['POST', /^\/api\/media\/multipart\/[^/]+$/, ALL],
  ['DELETE', /^\/api\/media\/multipart\/[^/]+$/, ALL],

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
