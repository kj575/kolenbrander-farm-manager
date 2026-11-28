-- =====================================================================
-- FM360 migration 7: the advisor's fertiliser program, foliar feeding and
-- orchard tasks (reminders), and records of what was done.
-- Safe to run once on an existing FM360 database (Supabase SQL Editor).
-- =====================================================================

create table farm_program_items (
  id           serial primary key,
  farm_id      uuid not null references farms(id),
  item_date    date not null,                 -- week the advisor plans it
  kind         text not null check (kind in ('fertiliser', 'foliar', 'soil', 'task')),
  title        text not null,
  details      text,
  field_codes  text[] not null default '{}',  -- advisor fields it applies to
  sort_order   int not null default 0,
  source       text,
  active       boolean not null default true,
  unique (farm_id, id)
);
create index farm_program_items_date on farm_program_items(farm_id, item_date);

-- Amounts per advisor field; FM360 gives the average over the fields to the whole orchard
create table farm_program_products (
  id           serial primary key,
  farm_id      uuid not null references farms(id),
  item_id      int not null,
  sort_order   int not null default 0,
  product      text not null,
  field_code   text not null,
  kg_per_ha    numeric(10,3) not null check (kg_per_ha >= 0),
  g_per_plant  numeric(10,3),
  foreign key (farm_id, item_id) references farm_program_items(farm_id, id)
);

create table farm_program_done (
  id           uuid primary key,
  farm_id      uuid not null references farms(id),
  item_id      int not null,
  done_on      date not null,
  status       text not null default 'done' check (status in ('done', 'skipped')),
  products     jsonb not null default '[]',   -- [{product, kg}] actually applied
  block_codes  text[] not null default '{}',
  done_by      text,
  notes        text,
  recorded_by  uuid references profiles(id),
  created_at   timestamptz not null default now(),
  foreign key (farm_id, item_id) references farm_program_items(farm_id, id)
);

do $$ declare t text; begin
  foreach t in array array['farm_program_items','farm_program_products','farm_program_done'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy %I on %I for select to authenticated using (is_farm_member(farm_id))', t || '_read', t);
  end loop;
  foreach t in array array['farm_program_items','farm_program_products'] loop
    execute format('create policy %I on %I for insert to authenticated with check (is_farm_manager(farm_id))', t || '_ins', t);
    execute format('create policy %I on %I for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id))', t || '_upd', t);
  end loop;
end $$;
create policy farm_program_done_ins on farm_program_done for insert to authenticated with check (is_farm_capturer(farm_id) and recorded_by = auth.uid());
select fm360_protect(array['farm_program_items','farm_program_products','farm_program_done']);

-- Farm Kolenbrander: Agriwiz 2026/27 fertiliser, foliar feeding and orchard tasks (diary, report 17 Feb 2026)
do $$
declare f uuid := '0f360000-0000-4000-8000-00000000f001';
begin
  if not exists (select 1 from farms where id = f) or exists (select 1 from farm_program_items where farm_id = f) then return; end if;
  create temp table _fi(n int, d date, k text, t text, det text, fs text[]) on commit drop;
  insert into _fi values
    (1,'2026-01-26','task','Follow-up pruning','Remove water-shoots and thin re-growth.','{MAC816,A4,A4MID}'),
    (2,'2026-01-26','foliar','Copper EDTA with insecticide','Spray 500 g/ha Copper EDTA chelate with the insecticide when spraying in this period.','{MAC816}'),
    (3,'2026-02-09','foliar','Foliar spray on late summer flush','Mix into 100 L water: 150 ml Kelpak / Eclomax / Kel-P-Max; 150 g Solubor; 150 ml Zinc Nitrate.','{MAC816,A4,A4MID}'),
    (4,'2026-03-02','task','Phytophthora: treat trunk wounds','Treat the lower 30–40 cm of trunks with 50% diluted Hygrophos (A4 Middel: Fighter 350) stem paint with Eco blue dye. Paint actively bleeding wounds with: 500 g Mancozeb, 500 g copper oxychloride, 250 ml wood glue, 2 L tree paint / PVA.','{MAC816,A4,A4MID}'),
    (5,'2026-03-16','soil','Soil correction: gypsum','Apply the recommended gypsum (soil amelioration table): Mac-816 1.336 t/ha, Mac-A4 1.327 t/ha, Mac-A4 Middel 0.868 t/ha. Agriwiz plans it in March (A4 Middel) and June (816, A4).','{MAC816,A4,A4MID}'),
    (6,'2026-03-23','task','Test nuts for maturity','Test nuts weekly for maturity.','{MAC816,A4,A4MID}'),
    (7,'2026-04-13','task','Strip harvest','Strip harvest nuts when ready.','{MAC816,A4,A4MID}'),
    (8,'2026-04-20','foliar','Foliar spray MKP 1%','Foliar spray MKP at 1% (1 kg per 100 L water).','{A4MID}'),
    (9,'2026-04-27','fertiliser','Post-harvest fertiliser','LAN, Supers, potassium sulphate and Solubor. Prune after harvest when it cools off (not before early May).','{MAC816,A4,A4MID}'),
    (10,'2026-05-11','foliar','Foliar spray KNO3 1%','Potassium nitrate at 1% (1 kg per 100 L) when harvesting is finished. Trees not under moisture stress; below 25°C.','{MAC816,A4,A4MID}'),
    (11,'2026-05-18','task','Complete after-harvest pruning',null,'{MAC816,A4,A4MID}'),
    (12,'2026-05-25','task','Irrigation system evaluation and maintenance',null,'{MAC816,A4,A4MID}'),
    (13,'2026-06-29','fertiliser','Pre-flowering fertiliser','LAN and EcoGRL Ca.','{MAC816,A4,A4MID}'),
    (14,'2026-06-29','foliar','Copper oxychloride on flower panicles','Copper oxychloride 200 g per 100 L water when flower panicles become visible (5 mm). Spray below 25°C. (A4 Middel also CuSO4 3.66 kg/ha in the week of 6 July.)','{MAC816,A4,A4MID}'),
    (15,'2026-07-06','task','Bring in beehives','Introduce beehives when flowers are 20% open.','{MAC816,A4,A4MID}'),
    (16,'2026-07-13','task','Skirting, height control and access pruning','If required.','{MAC816,A4,A4MID}'),
    (17,'2026-07-20','task','Water management critical until end of December',null,'{MAC816,A4,A4MID}'),
    (18,'2026-07-27','foliar','Foliar spray: panicles 50% expanded','Mix into 100 L water: 150 ml zinc nitrate; 150 g Solubor; 150 ml Kelpak / Eclomax / Kel-P-Max. (A4 Middel: K, Zinc and Boron "to Perform" at label rate + 150 ml Kelpak.) Spray below 28°C.','{MAC816,A4,A4MID}'),
    (19,'2026-08-24','foliar','Foliar spray: florets about to open','Mix into 100 L water: 150 ml zinc nitrate; 150 g Solubor; 150 ml Kelpak / Eclomax / Kel-P-Max. (A4 Middel, week of 17 Aug: "Flower Power" at label rate + 150 ml Kelpak.)','{MAC816,A4,A4MID}'),
    (20,'2026-08-31','fertiliser','Flowering / fruit-set fertiliser','LAN, potassium sulphate, Solubor, zinc sulphate and sodium molybdate.','{MAC816,A4,A4MID}'),
    (21,'2026-09-14','foliar','Foliar spray calcium on 2–5 mm nuts','150 ml Kelpak per 100 L and 1% calcium nitrate (or Calcinator at label rate) on 2–5 mm nuts, below 28°C.','{A4MID}'),
    (22,'2026-10-05','fertiliser','Potassium at start of fruit drop','Apply K at the start of physiological fruit drop.','{MAC816,A4,A4MID}'),
    (23,'2026-11-02','fertiliser','Nitrogen','LAN.','{MAC816,A4,A4MID}'),
    (24,'2026-11-09','task','Annual soil, leaf and water analysis',null,'{MAC816,A4,A4MID}'),
    (25,'2026-11-09','task','Phytophthora check','Phosphonate stem painting on trees with Phytophthora symptoms. Treat yellow trees with a soil application of iron chelate.','{A4MID}'),
    (26,'2026-11-16','foliar','Foliar spray with nut-borer spray','Mix into 100 L water: KNO3 400 g; MKP 250 g. Spray with the nut borer applications, below 28°C.','{A4MID}'),
    (27,'2026-11-23','fertiliser','Potassium (nut fill)','Potassium sulphate. Agriwiz: Mac-816 in the week of 23 Nov, Mac-A4 and Mac-A4 Middel in the week of 30 Nov — given once for all blocks.','{MAC816,A4,A4MID}'),
    (28,'2026-11-30','task','Water-shoot control',null,'{MAC816,A4,A4MID}'),
    (29,'2026-12-28','task','Measure canopy radius','Measure the canopy radius of an average tree per block.','{MAC816,A4,A4MID}'),
    (30,'2027-01-11','fertiliser','Summer fertiliser','LAN, Solubor and zinc sulphate. Follow-up pruning: break out most water-shoots.','{MAC816,A4,A4MID}'),
    (31,'2027-01-18','foliar','Foliar spray on late summer flush','Mix into 100 L water: 150 ml Kelpak; 150 g Flobor; 200 ml zinc nitrate. Below 28°C.','{A4MID}');
  create temp table _fp(n int, s int, p text, fc text, kg numeric, g numeric) on commit drop;
  insert into _fp values
    (5,1,'Gypsum','MAC816',1336,null),
    (5,1,'Gypsum','A4',1327,null),
    (5,1,'Gypsum','A4MID',868,null),
    (9,1,'LAN (28% N)','MAC816',36.8,118),
    (9,1,'LAN (28% N)','A4',46.1,148),
    (9,1,'LAN (28% N)','A4MID',43.1,138),
    (9,2,'Supers','MAC816',130,415),
    (9,2,'Supers','A4',93.6,299),
    (9,2,'Supers','A4MID',119,380),
    (9,3,'K2SO4 (42% K)','MAC816',53.3,170),
    (9,3,'K2SO4 (42% K)','A4',47.8,153),
    (9,3,'K2SO4 (42% K)','A4MID',61.8,198),
    (9,4,'Solubor (20% B)','MAC816',2.02,6.46),
    (9,4,'Solubor (20% B)','A4',1.99,6.36),
    (9,4,'Solubor (20% B)','A4MID',1.89,6.04),
    (13,1,'LAN (28% N)','MAC816',55.2,177),
    (13,1,'LAN (28% N)','A4',69.2,221),
    (13,1,'LAN (28% N)','A4MID',64.7,207),
    (13,2,'EcoGRL Ca','MAC816',17.3,55.2),
    (13,2,'EcoGRL Ca','A4',54.5,174),
    (13,2,'EcoGRL Ca','A4MID',65.5,210),
    (20,1,'LAN (28% N)','MAC816',36.8,118),
    (20,1,'LAN (28% N)','A4',46.1,148),
    (20,1,'LAN (28% N)','A4MID',43.1,138),
    (20,2,'K2SO4 (42% K)','MAC816',58.1,186),
    (20,2,'K2SO4 (42% K)','A4',48.3,155),
    (20,2,'K2SO4 (42% K)','A4MID',62.4,200),
    (20,3,'Solubor (20% B)','MAC816',2.02,6.46),
    (20,3,'Solubor (20% B)','A4',1.99,6.36),
    (20,3,'Solubor (20% B)','A4MID',1.89,6.04),
    (20,4,'ZnSO4 (21% Zn)','MAC816',8.02,25.7),
    (20,4,'ZnSO4 (21% Zn)','A4',7.49,24),
    (20,4,'ZnSO4 (21% Zn)','A4MID',6.86,21.9),
    (20,5,'Sodium molybdate (NaMo)','MAC816',0.046,0.147),
    (20,5,'Sodium molybdate (NaMo)','A4',0.103,0.33),
    (20,5,'Sodium molybdate (NaMo)','A4MID',0.091,0.291),
    (22,1,'K2SO4 (42% K)','MAC816',62.6,200),
    (22,1,'K2SO4 (42% K)','A4',54.0,173),
    (22,1,'K2SO4 (42% K)','A4MID',69.9,224),
    (23,1,'LAN (28% N)','MAC816',36.8,118),
    (23,1,'LAN (28% N)','A4',46.1,148),
    (23,1,'LAN (28% N)','A4MID',43.1,138),
    (27,1,'K2SO4 (42% K)','MAC816',107,341),
    (27,1,'K2SO4 (42% K)','A4',95.7,306),
    (27,1,'K2SO4 (42% K)','A4MID',124,396),
    (30,1,'LAN (28% N)','MAC816',18.4,58.8),
    (30,1,'LAN (28% N)','A4',23.1,73.8),
    (30,1,'LAN (28% N)','A4MID',21.6,69),
    (30,2,'Solubor (20% B)','MAC816',2.02,6.46),
    (30,2,'Solubor (20% B)','A4',1.99,6.36),
    (30,2,'Solubor (20% B)','A4MID',1.89,6.04),
    (30,3,'ZnSO4 (21% Zn)','MAC816',8.02,25.7),
    (30,3,'ZnSO4 (21% Zn)','A4',7.49,24),
    (30,3,'ZnSO4 (21% Zn)','A4MID',6.86,21.9);
  insert into farm_program_items(farm_id, item_date, kind, title, details, field_codes, sort_order, source)
  select f, d, k, t, det, fs, n, 'Agriwiz diary 2026/27 (report 17 Feb 2026)' from _fi;
  insert into farm_program_products(farm_id, item_id, sort_order, product, field_code, kg_per_ha, g_per_plant)
  select f, (select id from farm_program_items i where i.farm_id = f and i.sort_order = _fp.n), s, p, fc, kg, g from _fp;
end $$;
