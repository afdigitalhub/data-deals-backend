-- Stage 7: moving words strip on the home page, dashboard and stores. Editable in Admin -> Site & brand.
INSERT INTO settings (key, value) VALUES ('marquee', '{
  "enabled": true,
  "live_facts": true,
  "items": ["Cheap data for MTN, AirtelTigo and Telecel", "Pay with Mobile Money", "Most bundles arrive in minutes", "Numbers checked before you pay",
            "Spin and win after every order", "Become an agent and earn", "Live delivery tracking", "Support on WhatsApp"]
}') ON CONFLICT (key) DO NOTHING;
