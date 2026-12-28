// The vendors a company relies on, named from its public DNS records: the services its SPF record lets send mail for it
// (include: targets), and the services its own subdomains point at (CNAMEs of investors., careers., shop. and others).
// One set of rules for the nightly build (scripts/build-vendors.mjs) and the chain builder. A value that matches no rule
// names no vendor: it is kept as a record but never guessed at.
import { RULES as PROVIDER_RULES, PROVIDERS } from '../classify.mjs';

// [regex on the record value, vendor id]. First rule that matches names it.
export const VENDOR_RULES = [
  [/(^|\.)mandrillapp\.com$/, 'mandrill'], [/(^|\.)mcsv\.net$|(^|\.)mailchimp(app)?\.com$|(^|\.)list-manage\.com$/, 'mailchimp'],
  [/(^|\.)sendgrid\.(net|com)$/, 'sendgrid'], [/(^|\.)mailgun\.(org|com)$/, 'mailgun'], [/(^|\.)amazonses\.com$/, 'amazonses'],
  [/(^|\.)exacttarget\.com$|(^|\.)exct\.net$|(^|\.)marketingcloudapps\.com$/, 'sfmc'], [/(^|\.)pardot\.com$/, 'pardot'],
  [/(^|\.)salesforce\.com$|(^|\.)force\.com$|(^|\.)salesforce-sites\.com$|(^|\.)my\.site\.com$/, 'salesforce'],
  [/(^|\.)sapsf\.(com|eu)$|(^|\.)successfactors\.(com|eu)$/, 'successfactors'], [/(^|\.)createsend\.com$|(^|\.)cmail\d*\.com$/, 'campaignmonitor'],
  [/(^|\.)exclaimer\.net$/, 'exclaimer'], [/(^|\.)knowbe4\.com$/, 'knowbe4'], [/(^|\.)miraqle\.com$/, 'miraqle'],
  [/(^|\.)hubspotemail\.net$/, 'hubspotmail'], [/(^|\.)vali\.email$/, 'valimail'], [/(^|\.)emailsignatures365\.com$/, 'codetwo'],
  [/(^|\.)qualtrics\.com$|(^|\.)qemailserver\.com$/, 'qualtrics'], [/(^|\.)zendesk\.com$|(^|\.)zdassets\.com$/, 'zendesk'],
  [/(^|\.)yardi\.com$/, 'yardi'], [/(^|\.)service-now\.com$|(^|\.)servicenow\.com$/, 'servicenow'], [/(^|\.)mktomail\.com$|(^|\.)mktoweb\.com$|(^|\.)mktossl\.com$|(^|\.)marketo\.com$/, 'marketo'],
  [/(^|\.)elasticemail\.com$/, 'elasticemail'], [/(^|\.)atlassian\.net$|(^|\.)stspg-customer\.com$|(^|\.)statuspage\.io$/, 'atlassian'],
  [/(^|\.)autotask\.net$/, 'autotask'], [/(^|\.)t1cloud\.com$|(^|\.)technologyonecorp\.com$/, 'technologyone'], [/(^|\.)eskerondemand\.com$/, 'esker'],
  [/(^|\.)eventsairmail\.com$/, 'eventsair'], [/(^|\.)fraedom\.com$/, 'fraedom'], [/(^|\.)intacct\.com$/, 'intacct'], [/(^|\.)workhuman\.com$/, 'workhuman'],
  [/(^|\.)docebosaas\.com$/, 'docebo'], [/(^|\.)ondmarc\.com$/, 'ondmarc'], [/(^|\.)tessian-gw\.com$/, 'tessian'], [/(^|\.)dynamics\.com$/, 'dynamics'],
  [/(^|\.)avature\.net$/, 'avature'], [/(^|\.)myworkdayjobs\.com$|(^|\.)myworkday\.com$|(^|\.)workday\.com$/, 'workday'],
  [/(^|\.)smartrecruiters\.com$/, 'smartrecruiters'], [/(^|\.)greenhouse\.io$/, 'greenhouse'], [/(^|\.)lever\.co$/, 'lever'],
  [/(^|\.)pageuppeople\.com$|(^|\.)pageup\.com\.au$/, 'pageup'], [/(^|\.)taleo\.net$/, 'taleo'], [/(^|\.)jobadder\.com$/, 'jobadder'], [/(^|\.)icims\.com$/, 'icims'],
  [/(^|\.)okta\.com$|(^|\.)oktapreview\.com$|(^|\.)okta-emea\.com$/, 'okta'], [/(^|\.)auth0\.com$/, 'auth0'], [/(^|\.)b2clogin\.com$/, 'azureb2c'],
  [/(^|\.)freshdesk\.com$|(^|\.)freshservice\.com$/, 'freshworks'], [/(^|\.)intercom\.io$/, 'intercom'], [/(^|\.)bigcommerce\.com$/, 'bigcommerce'],
  [/(^|\.)demandware\.net$/, 'sfcc'], [/(^|\.)computershare\.com$/, 'computershare'], [/(^|\.)linkmarketservices\.com\.au$|(^|\.)linkgroup\.com$/, 'linkmarket'],
  [/(^|\.)smtp2go\.com$/, 'smtp2go'], [/(^|\.)sparkpostmail\.com$/, 'sparkpost'], [/(^|\.)postmarkapp\.com$/, 'postmark'], [/(^|\.)sendinblue\.com$|(^|\.)brevo\.com$/, 'brevo'],
  [/(^|\.)mailjet\.com$/, 'mailjet'], [/(^|\.)oraclecloud\.com$|(^|\.)oraclecms\.com$|(^|\.)en25\.com$/, 'oracle'], [/(^|\.)mykronos\.com$/, 'ukg'],
  [/(^|\.)xero\.com$/, 'xero'], [/(^|\.)staffbase\.com$/, 'staffbase'], [/(^|\.)navexglobal\.com$/, 'navex'], [/(^|\.)retarus\.com$/, 'retarus'],
  [/(^|\.)megaport\.com$/, 'megaport'], [/(^|\.)cpmails\.com$/, 'cpmails'], [/(^|\.)powerspf\.com$/, 'powerspf'], [/(^|\.)fortimailcloud\.com$/, 'fortimail'],
  [/(^|\.)wordpress\.com$|(^|\.)wpcomstaging\.com$/, 'wordpresscom'], [/(^|\.)github\.io$/, 'githubpages'], [/(^|\.)herokudns\.com$|(^|\.)herokuapp\.com$/, 'heroku'],
  [/(^|\.)cloudinary\.com$/, 'cloudinary'], [/(^|\.)imgix\.net$/, 'imgix'], [/(^|\.)unbouncepages\.com$/, 'unbounce'], [/(^|\.)ghost\.io$/, 'ghost'],
  [/(^|\.)corporate-ir\.net$/, 'nasdaqir'], [/(^|\.)phenompeople\.(net|com)$/, 'phenom'], [/(^|\.)mktocloud\.com$/, 'marketo'],
  [/(^|\.)quest-on-demand\.com$/, 'quest'], [/(^|\.)successfactors\.com$/, 'successfactors'], [/(^|\.)jobs2web\.com$/, 'successfactors'],
  [/(^|\.)braze\.com$|(^|\.)braze\.eu$/, 'braze'], [/(^|\.)iterable\.com$/, 'iterable'], [/(^|\.)klaviyo(mail)?\.com$/, 'klaviyo'], [/(^|\.)stripe\.com$/, 'stripe'],
];

export const VENDORS = {
  mandrill: 'Mailchimp Transactional (Mandrill)', mailchimp: 'Mailchimp', sendgrid: 'SendGrid', mailgun: 'Mailgun', amazonses: 'Amazon SES',
  sfmc: 'Salesforce Marketing Cloud', pardot: 'Salesforce Pardot', salesforce: 'Salesforce', successfactors: 'SAP SuccessFactors', campaignmonitor: 'Campaign Monitor',
  exclaimer: 'Exclaimer', knowbe4: 'KnowBe4', miraqle: 'Miraqle', hubspotmail: 'HubSpot email', valimail: 'Valimail', codetwo: 'CodeTwo',
  qualtrics: 'Qualtrics', zendesk: 'Zendesk', yardi: 'Yardi', servicenow: 'ServiceNow', marketo: 'Adobe Marketo', elasticemail: 'Elastic Email',
  atlassian: 'Atlassian', autotask: 'Autotask', technologyone: 'TechnologyOne', esker: 'Esker', eventsair: 'EventsAir', fraedom: 'Fraedom', intacct: 'Sage Intacct',
  workhuman: 'Workhuman', docebo: 'Docebo', ondmarc: 'Red Sift OnDMARC', tessian: 'Tessian', dynamics: 'Microsoft Dynamics', avature: 'Avature', workday: 'Workday',
  smartrecruiters: 'SmartRecruiters', greenhouse: 'Greenhouse', lever: 'Lever', pageup: 'PageUp', taleo: 'Oracle Taleo', jobadder: 'JobAdder', icims: 'iCIMS',
  okta: 'Okta', auth0: 'Auth0', azureb2c: 'Microsoft Entra B2C', freshworks: 'Freshworks', intercom: 'Intercom', bigcommerce: 'BigCommerce',
  sfcc: 'Salesforce Commerce Cloud', computershare: 'Computershare', linkmarket: 'Link Market Services', smtp2go: 'SMTP2GO', sparkpost: 'SparkPost',
  postmark: 'Postmark', brevo: 'Brevo', mailjet: 'Mailjet', oracle: 'Oracle Cloud', ukg: 'UKG (Kronos)', xero: 'Xero', staffbase: 'Staffbase', navex: 'NAVEX',
  retarus: 'Retarus', megaport: 'Megaport', cpmails: 'CPMails', powerspf: 'PowerSPF', fortimail: 'FortiMail Cloud', wordpresscom: 'WordPress.com',
  githubpages: 'GitHub Pages', heroku: 'Heroku', cloudinary: 'Cloudinary', imgix: 'imgix', unbounce: 'Unbounce', ghost: 'Ghost', braze: 'Braze',
  iterable: 'Iterable', klaviyo: 'Klaviyo', stripe: 'Stripe', nasdaqir: 'Nasdaq IR websites', phenom: 'Phenom', quest: 'Quest On Demand',
};

// The subdomains read for every company. Each one that is an alias (CNAME) of a vendor or a provider is a dependency.
export const SUBDOMAINS = ['investors', 'investor', 'ir', 'shareholders', 'careers', 'jobs', 'shop', 'store', 'status', 'help', 'support', 'login', 'pay', 'news', 'email', 'go', 'info'];
// What a dependency is used for, in words, from the record that shows it.
export const USE_WORDS = {
  spf: 'sends email for it', investors: 'serves its investor pages', investor: 'serves its investor pages', ir: 'serves its investor pages', shareholders: 'serves its shareholder pages',
  careers: 'serves its careers pages', jobs: 'serves its jobs pages', shop: 'serves its online shop', store: 'serves its online store', status: 'serves its status page',
  help: 'serves its help pages', support: 'serves its support pages', login: 'serves its sign in page', pay: 'serves its payment pages', news: 'serves its news pages',
  email: 'serves its email links', go: 'serves its campaign pages', info: 'serves its information pages', front: 'serves its front door', dns: 'answers its name lookups',
};

const node = (kind, id) => ({ kind, id, name: kind === 'vendor' ? (VENDORS[id] || id) : (PROVIDERS[id] || id) });

// A record value names a provider (front door rules) first, then a vendor. Returns { kind, id, name } or null.
export function nameHop(value, role = 'front') {
  const v = String(value || '').toLowerCase().replace(/\.$/, '');
  for (const [rx, id] of PROVIDER_RULES[role] || []) if (rx.test(v)) return node('provider', id);
  for (const [rx, id] of VENDOR_RULES) if (rx.test(v)) return node('vendor', id);
  return null;
}
export const vendorOf = (value) => { const v = String(value || '').toLowerCase().replace(/\.$/, ''); for (const [rx, id] of VENDOR_RULES) if (rx.test(v)) return node('vendor', id); return null; };

// The domain a host belongs to: example.com from a.b.example.com, example.com.au from x.example.com.au.
const TWO_LEVEL = /\.(com|net|org|edu|gov|asn|id|co|ac)\.(au|nz|uk|jp|za|br|in|sg)$|\.co\.[a-z]{2}$/;
export function baseDomain(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  const parts = h.split('.');
  return parts.slice(TWO_LEVEL.test(h) ? -3 : -2).join('.');
}
