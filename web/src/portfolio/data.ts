import logos from './logos.json';

const u = (id: string) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=640&h=400&q=70`;
/** A real photo for each service. Website services also get a small sample of what the finished site could look like. */
export const PICS: Record<string, { src: string; alt: string; at?: string; site?: { url: string; menu: string[]; line: string; button: string } }> = {
  'landing-page': { src: u('1611432579402-7037e3e2c1e4'), alt: 'Smiling business owner holding a tablet', at: '50% 20%', site: { url: 'yourbrand.com', menu: ['Offer', 'Reviews', 'Join'], line: 'One offer. One button.', button: 'Get started' } },
  'business-website': { src: u('1573167710701-35950a41e251'), alt: 'Two women in a business meeting', site: { url: 'yourcompany.com', menu: ['About', 'Services', 'Contact'], line: 'We help you grow.', button: 'Talk to us' } },
  'portfolio-website': { src: u('1596923322832-ada855ab1a61'), alt: 'Photographer holding a camera to his eye', site: { url: 'yourname.com', menu: ['Work', 'About', 'Hire me'], line: 'See my work.', button: 'View gallery' } },
  'school-church-website': { src: u('1567057420215-0afa9aa9253a'), alt: 'Pupils in green uniforms writing in class', site: { url: 'yourschool.com', menu: ['Admissions', 'News', 'Events'], line: 'Admissions are open.', button: 'Apply now' } },
  'restaurant-website': { src: u('1665332195309-9d75071138f0'), alt: 'Jollof rice with grilled fish and fresh pepper', site: { url: 'yourrestaurant.com', menu: ['Menu', 'Location', 'Order'], line: 'Hot jollof, ready today.', button: 'Order now' } },
  'online-store': { src: u('1441986300917-64674bd600d8'), alt: 'Clothing shop with shelves and rails of clothes', site: { url: 'yourstore.com', menu: ['New in', 'Shop', 'Cart'], line: 'New stock is in.', button: 'Shop now' } },
  'booking-website': { src: u('1686671805337-7d8aa64b965f'), alt: 'Barber trimming a client’s beard', site: { url: 'yoursalon.com', menu: ['Services', 'Times', 'Book'], line: 'Pick a time. Sit down.', button: 'Book a slot' } },
  'custom-web-app': { src: u('1551288049-bebda4e38f71'), alt: 'Dashboard with charts on a screen' },
  'website-redesign': { src: u('1587440871875-191322ee64b0'), alt: 'People sketching website pages on paper' },
  'bug-fixes': { src: u('1607706189992-eae578626c86'), alt: 'Website code on a dark screen' },
  'website-maintenance': { src: u('1498050108023-c5249f4df085'), alt: 'Laptop with code on a clean desk' },
  'domain-registration': { src: u('1467232004584-a241de8bcf5d'), alt: 'Two screens on a desk at night' },
  'web-hosting': { src: u('1695668548342-c0c1ad479aee'), alt: 'Rack of servers in a server room' },
  'ssl-certificate': { src: u('1614064548237-096f735f344f'), alt: 'Padlock on a laptop keyboard with light trails' },
  'google-business': { src: u('1548345680-f5475ea5df84'), alt: 'Map with a business pin open on a phone' },
  seo: { src: u('1594663653925-365bcbf7ef86'), alt: 'Google search open on a phone' },
  speed: { src: u('1605896163420-830698e44fb1'), alt: 'Young man smiling at his phone', at: '60% 30%' },
};

export interface Project { id: string; name: string; kind: string; host: string; url: string | null; inside?: string; desk?: string; phone?: string; photo?: string; short: string; about: string; built: string[]; tech: string[]; tone: string }
export const PROJECTS: Project[] = [
  {
    id: 'aig', name: 'AIG Data Solution', kind: 'Data and airtime store', host: 'aigdatasolution.com', url: 'https://aigdatasolution.com', desk: '/img/aig-desk.webp', phone: '/img/aig-phone.webp', tone: '#1B7A4B',
    short: 'A full data and airtime store for Ghana, with Mobile Money payments, agent stores and a complete admin.',
    about: 'People buy MTN, Telecel and AirtelTigo data, pay with Mobile Money and follow the order live. Agents open their own stores on the same system, and the owner runs the whole business from one admin.',
    built: ['Mobile Money and card checkout through Paystack', 'Agent and sub-agent accounts with wallets and withdrawals', 'A store page for every agent', 'Live order tracking and delivery updates', 'Admin for orders, prices, suppliers and refunds', 'Installs on a phone like an app'],
    tech: ['TypeScript', 'React', 'Node.js', 'PostgreSQL', 'Paystack', 'PWA'],
  },
  {
    id: 'richies', name: 'RICHIE’S DATA CENTER', kind: 'Data bundle platform', host: 'richiesdata.com', url: 'https://richiesdata.com', desk: '/img/rdc-desk.webp', phone: '/img/rdc-phone.webp', tone: '#2447B8',
    short: 'A clean blue and white data platform where customers pick a bundle, pay, and track it to the phone.',
    about: 'Built for a data business with its own brand, prices and agents. A customer chooses the network, enters a number, pays, and watches the order move. New numbers can be checked before money is spent.',
    built: ['Buy data in a few taps, with or without an account', 'Number check before payment', 'Agent accounts, commissions and stores', 'Order tracking by order number or phone number', 'Light and dark design', 'Admin with reports, messages and page settings'],
    tech: ['TypeScript', 'React', 'Node.js', 'PostgreSQL', 'Paystack', 'PWA'],
  },
  {
    id: 'academy', name: 'AF Digital Hub Academy', kind: 'Course website', host: 'afdigitalhubacademy.com', url: 'https://afdigitalhubacademy.com', photo: '/img/academy.jpg', tone: '#B3272D',
    short: 'The website for my own academy, where people read about the course and buy it online.',
    about: 'A sales page for my own academy. It explains the course module by module, answers the common questions, and sends buyers to checkout or to WhatsApp.',
    built: ['Course outline that opens module by module', 'Buy button that goes straight to checkout', 'Questions and answers', 'Email sign-up form', 'WhatsApp contact'],
    tech: ['HTML', 'CSS', 'JavaScript', 'Netlify'],
  },
  {
    id: 'pmsomel', name: 'Pmsomel Enterprise', kind: 'Online fashion store', host: 'Sneakers, outfits and shoes', url: null, inside: '/item/pmsomel-enterprise', photo: '/img/pmsomel.jpg', tone: '#8A5A2B',
    short: 'An online store for sneakers and outfits. Customers fill a bag and send the order to WhatsApp.',
    about: 'A fashion store built for a seller in Elubo. Customers browse by category, choose a size, and send the full order to WhatsApp with one tap. The owner adds photos and prices from his phone.',
    built: ['Product pages with photos, sizes and colours', 'Bag and WhatsApp ordering', 'Saved items and order tracking', 'Owner admin for items, prices and photos'],
    tech: ['TypeScript', 'React', 'Node.js', 'PostgreSQL'],
  },
];

const L = logos as Record<string, string>;
export const STACK: Array<{ name: string; what: string; color: string; path?: string }> = [
  { name: 'HTML', what: 'Page structure', color: '#E8633B', path: L.html5 },
  { name: 'CSS', what: 'Design and motion', color: '#8E63D9', path: L.css },
  { name: 'JavaScript', what: 'Interaction', color: '#F7DF1E', path: L.javascript },
  { name: 'TypeScript', what: 'Safer code', color: '#4A90E2', path: L.typescript },
  { name: 'React', what: 'Screens and apps', color: '#61DAFB', path: L.react },
  { name: 'Three.js', what: '3D on the web', color: '#FFFFFF', path: L.threedotjs },
  { name: 'Node.js', what: 'Server side', color: '#6CC24A', path: L.nodedotjs },
  { name: 'PostgreSQL', what: 'Database', color: '#6D97F5', path: L.postgresql },
  { name: 'Paystack', what: 'MoMo and cards', color: '#22C1F1' },
  { name: 'PWA', what: 'Sites that install', color: '#9A6BFF', path: L.pwa },
  { name: 'GitHub', what: 'Code and history', color: '#FFFFFF', path: L.github },
  { name: 'Render', what: 'Hosting', color: '#FFFFFF', path: L.render },
];
