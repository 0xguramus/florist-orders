// მაღაზია ერთია. ბაზის ზოგ ცხრილს (shifts, checklist_runs, checklist_templates) shop სვეტი აქვს NOT NULL + CHECK შეზღუდვით,
// ამიტომ ახალ ჩანაწერებში ყოველთვის ეს ერთი შიდა მნიშვნელობა იწერება. ეკრანზე და API-ს პასუხებში ის არსად ჩანს.
export const SHOP = 'mono';
