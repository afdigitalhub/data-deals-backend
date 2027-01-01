/** The price list. One place only: the website, the contact form and the search-engine data all read from here. */
export type Group = 'websites' | 'build' | 'setup';
export interface Service { id: string; name: string; price: string; unit?: string; low?: number; high?: number; group: Group; text: string }

export const SERVICES: Service[] = [
  { id: 'landing-page', name: 'One-page website (Landing Page)', price: 'GHS 500 – 800', low: 500, high: 800, group: 'websites', text: 'One strong page that explains your offer and sends people straight to your WhatsApp or sign-up form.' },
  { id: 'business-website', name: 'Basic Business Website (3–5 pages)', price: 'GHS 800 – 1,500', low: 800, high: 1500, group: 'websites', text: 'Home, about, services and contact pages that make your business look ready and easy to trust.' },
  { id: 'portfolio-website', name: 'Portfolio Website', price: 'GHS 600 – 1,200', low: 600, high: 1200, group: 'websites', text: 'Your work, your story and your contact in one place. Good for creatives, professionals and freelancers.' },
  { id: 'school-church-website', name: 'School/Church Website', price: 'GHS 1,000 – 2,000', low: 1000, high: 2000, group: 'websites', text: 'News, events, photos, admissions or service times, set out so parents and members find them fast.' },
  { id: 'restaurant-website', name: 'Restaurant Website', price: 'GHS 1,000 – 1,800', low: 1000, high: 1800, group: 'websites', text: 'Your menu with photos and prices, opening hours, location, and ordering through WhatsApp.' },
  { id: 'online-store', name: 'E-commerce Website (Online Store)', price: 'GHS 1,000 – 10,000', low: 1000, high: 10000, group: 'websites', text: 'Products, cart, Mobile Money and card payments, order tracking, and an admin page you control.' },
  { id: 'booking-website', name: 'Booking Website', price: 'GHS 1,500 – 5,000', low: 1500, high: 5000, group: 'websites', text: 'Clients pick a service, a date and a time. You see every booking in one list and stop mixing them up.' },
  { id: 'custom-web-app', name: 'Custom Web Application', price: 'GHS 2,500 – 12,000', low: 2500, high: 12000, group: 'build', text: 'A system built around how you work: accounts, dashboards, payments, reports and the rules you need.' },
  { id: 'website-redesign', name: 'Website Redesign', price: 'GHS 600 – 1,500', low: 600, high: 1500, group: 'build', text: 'I take the site you already have and give it a modern look that is faster and works well on phones.' },
  { id: 'bug-fixes', name: 'Bug Fixes', price: 'GHS 50 – 250', unit: 'per issue', low: 50, high: 250, group: 'build', text: 'Something broken? Send me the link and what is going wrong. I find the cause and repair it.' },
  { id: 'website-maintenance', name: 'Monthly Website Maintenance', price: 'GHS 100 – 400', unit: 'per month', low: 100, high: 400, group: 'build', text: 'Updates, backups, small changes and regular checks, so your site keeps working while you run the business.' },
  { id: 'domain-registration', name: 'Domain Registration', price: 'Cost + Service Fee', group: 'setup', text: 'I help you choose the right name, register it for you, and connect it to your website.' },
  { id: 'web-hosting', name: 'Web Hosting Setup', price: 'GHS 100 – 300', low: 100, high: 300, group: 'setup', text: 'Your website placed on reliable hosting, set up properly and ready for visitors.' },
  { id: 'ssl-certificate', name: 'SSL Certificate Setup', price: 'GHS 50 – 150', low: 50, high: 150, group: 'setup', text: 'The padlock in the browser. It protects your visitors and removes the "Not secure" warning.' },
  { id: 'google-business', name: 'Google Business/Profile Setup', price: 'GHS 100 – 250', low: 100, high: 250, group: 'setup', text: 'Your business on Google Search and Maps with your hours, photos, phone number and directions.' },
  { id: 'seo', name: 'SEO Optimization', price: 'GHS 200 – 800', low: 200, high: 800, group: 'setup', text: 'Page titles, descriptions, structure and speed put in order so Google understands what you sell.' },
  { id: 'speed', name: 'Website Speed Optimization', price: 'GHS 150 – 500', low: 150, high: 500, group: 'setup', text: 'Lighter pictures, cleaner code and better loading, so people on slow data do not give up and leave.' },
];

export const PRICE_NOTE = 'Prices may vary depending on project requirements. Contact us for a custom quote.';

/** Older catalogue items that the list above replaced. They stay in the admin but no longer show a second, different price to visitors. */
export const REPLACED_ITEMS = ['landing-page', 'portfolio-website', 'business-website', 'school-church-or-ngo-website', 'online-shop', 'web-or-mobile-app-pwa', 'monthly-care', 'domain-and-hosting-setup', 'google-and-seo-setup'];

export const quoteText = (s: Service) => `Hello Adonle, I would like a quote for: ${s.name} (${s.price}${s.unit ? ` ${s.unit}` : ''}).\n\nAbout my project: `;
