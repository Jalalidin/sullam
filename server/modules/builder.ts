// The AI module builder: "Describe the app you need" → a manifest draft a person reviews before
// installing. With a connected model the model writes the JSON; with the built-in demo model (or
// none) keyword rules in English and Arabic draft it. The same presets fill the Apps catalogue.
import { route, complete, RouteError } from '../providers/router.ts';
import { classRank, DATA_CLASSES, type DataClass } from '../config.ts';
import { className, highestClass } from '../agent/clearance.ts';
import { findInPersonText, sensitiveSettings } from '../sensitive.ts';
import type { User } from '../policy.ts';
import { normalizeManifest, slug, type Bi, type Manifest } from './manifest.ts';
import { getModule } from './registry.ts';

export interface ModelInfo {
  kind: 'demo' | 'model' | 'rules';
  name: string;
  reason: string;
}

export interface DraftResult {
  manifest: Manifest;
  samples: Record<string, any[]>;
  model: ModelInfo;
  preset: string | null;
  notes: Bi[];
}

// ---- field library ----------------------------------------------------------------------------
const DISTRICTS = [
  { id: 'al_waha', en: 'Al Waha', ar: 'الواحة' },
  { id: 'al_sidra', en: 'Al Sidra', ar: 'السدرة' },
  { id: 'al_bustan', en: 'Al Bustan', ar: 'البستان' },
  { id: 'al_nakheel', en: 'Al Nakheel', ar: 'النخيل' },
  { id: 'al_hadaba', en: 'Al Hadaba', ar: 'الهضبة' },
  { id: 'al_rimal', en: 'Al Rimal', ar: 'الرمال' },
];
const PRIORITY = [
  { id: 'low', en: 'Low', ar: 'منخفضة', tone: 'neutral' },
  { id: 'medium', en: 'Medium', ar: 'متوسطة', tone: 'info' },
  { id: 'high', en: 'High', ar: 'عالية', tone: 'attention' },
  { id: 'urgent', en: 'Urgent', ar: 'عاجلة', tone: 'danger' },
];

const F = {
  ref: (en = 'Reference', ar = 'المرجع') => ({ id: 'ref', type: 'text', label: { en, ar }, required: true, unique: true }),
  name: (en = 'Name', ar = 'الاسم') => ({ id: 'name', type: 'text', label: { en, ar }, required: true }),
  owner: () => ({ id: 'owner', type: 'user', label: { en: 'Owner', ar: 'المسؤول' } }),
  assigned: () => ({ id: 'assigned_to', type: 'user', label: { en: 'Assigned to', ar: 'المكلَّف' } }),
  notes: () => ({ id: 'notes', type: 'longtext', label: { en: 'Notes', ar: 'ملاحظات' } }),
  document: () => ({ id: 'document', type: 'file', label: { en: 'Document', ar: 'المستند' } }),
  email: () => ({ id: 'email', type: 'email', label: { en: 'Email', ar: 'البريد الإلكتروني' } }),
  phone: () => ({ id: 'phone', type: 'phone', label: { en: 'Phone', ar: 'الهاتف' } }),
  value: (en = 'Value', ar = 'القيمة') => ({ id: 'value_aed', type: 'money', currency: 'AED', label: { en, ar } }),
  date: (id: string, en: string, ar: string, required = false) => ({ id, type: 'date', label: { en, ar }, ...(required ? { required } : {}) }),
  district: () => ({ id: 'district', type: 'select', label: { en: 'District', ar: 'المنطقة' }, options: DISTRICTS }),
  priority: () => ({ id: 'priority', type: 'select', label: { en: 'Priority', ar: 'الأولوية' }, options: PRIORITY }),
  status: (options: any[]) => ({ id: 'status', type: 'select', label: { en: 'Status', ar: 'الحالة' }, required: true, options }),
};

/** ISO date n days from today, so sample records always look current. */
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

// ---- presets ----------------------------------------------------------------------------------
interface Preset {
  id: string;
  match: RegExp;
  build: () => { manifest: any; samples: Record<string, any[]> };
}

const PRESETS: Preset[] = [
  {
    id: 'contracts',
    match: /contract|vendor|supplier|procurement|purchase order|عقد|عقود|مورد|موردين|مشتريات/i,
    build: () => ({
      manifest: {
        id: 'contracts',
        name: { en: 'Vendor contracts', ar: 'عقود الموردين' },
        description: { en: 'Contracts with suppliers: value, dates, owner and renewal reminders.', ar: 'العقود مع الموردين: القيمة والتواريخ والمسؤول وتذكيرات التجديد.' },
        icon: 'file-pen-line',
        entities: [
          {
            id: 'contract',
            label: { en: 'Contract', ar: 'عقد' },
            plural: { en: 'Contracts', ar: 'العقود' },
            titleField: 'title',
            subtitleField: 'vendor',
            fields: [
              { id: 'title', type: 'text', label: { en: 'Contract', ar: 'العقد' }, required: true },
              { id: 'vendor', type: 'text', label: { en: 'Vendor', ar: 'المورد' }, required: true },
              F.value('Contract value', 'قيمة العقد'),
              F.date('start_date', 'Start date', 'تاريخ البدء'),
              F.date('renewal_date', 'Renewal date', 'تاريخ التجديد'),
              F.owner(),
              F.status([
                { id: 'draft', en: 'Draft', ar: 'مسودة' },
                { id: 'active', en: 'Active', ar: 'ساري' },
                { id: 'renewal_due', en: 'Renewal due', ar: 'مستحق التجديد' },
                { id: 'renewed', en: 'Renewed', ar: 'تم التجديد' },
                { id: 'ended', en: 'Ended', ar: 'منتهٍ', tone: 'neutral' },
              ]),
              F.document(),
              F.notes(),
            ],
            views: [{ id: 'all', type: 'table', label: { en: 'All contracts', ar: 'جميع العقود' }, columns: ['title', 'vendor', 'value_aed', 'renewal_date', 'owner', 'status'] }],
          },
        ],
      },
      samples: {
        contract: [
          { title: 'Lighting maintenance 2026', vendor: 'Noor Lighting Services', value_aed: 1840000, start_date: day(-300), renewal_date: day(24), owner: 'u_khalid', status: 'renewal_due' },
          { title: 'Landscaping and irrigation', vendor: 'Green Oasis Landscaping', value_aed: 960000, start_date: day(-120), renewal_date: day(245), owner: 'u_khalid', status: 'active' },
          { title: 'Office cleaning, main building', vendor: 'Sparkle Facility Care', value_aed: 312000, start_date: day(-400), renewal_date: day(-35), owner: 'u_aisha', status: 'ended' },
          { title: 'Fleet fuel cards', vendor: 'Wadi Fuel Partners', value_aed: 540000, start_date: day(-30), renewal_date: day(335), owner: 'u_aisha', status: 'active' },
          { title: 'Waste collection, north site', vendor: 'Clean Sands Environmental', value_aed: 2750000, start_date: day(5), renewal_date: day(370), owner: 'u_khalid', status: 'draft' },
        ],
      },
    }),
  },
  {
    id: 'leases',
    match: /lease|tenant|rent|landlord|property|unit|إيجار|ايجار|مستأجر|عقار|وحدة/i,
    build: () => ({
      manifest: {
        id: 'leases',
        name: { en: 'Property leases', ar: 'عقود الإيجار' },
        description: { en: 'Units let to tenants: rent, dates and renewals.', ar: 'الوحدات المؤجرة: الإيجار والتواريخ والتجديد.' },
        icon: 'building-2',
        entities: [
          {
            id: 'lease',
            label: { en: 'Lease', ar: 'عقد إيجار' },
            plural: { en: 'Leases', ar: 'عقود الإيجار' },
            titleField: 'unit',
            subtitleField: 'tenant',
            fields: [
              { id: 'unit', type: 'text', label: { en: 'Unit', ar: 'الوحدة' }, required: true },
              { id: 'tenant', type: 'text', label: { en: 'Tenant', ar: 'المستأجر' }, required: true },
              F.district(),
              { id: 'monthly_rent', type: 'money', currency: 'AED', label: { en: 'Monthly rent', ar: 'الإيجار الشهري' } },
              F.date('start_date', 'Start date', 'تاريخ البدء'),
              F.date('end_date', 'End date', 'تاريخ الانتهاء'),
              F.status([
                { id: 'active', en: 'Active', ar: 'ساري' },
                { id: 'expiring', en: 'Expiring', ar: 'قارب على الانتهاء' },
                { id: 'in_arrears', en: 'In arrears', ar: 'متأخر السداد' },
                { id: 'renewed', en: 'Renewed', ar: 'تم التجديد' },
                { id: 'ended', en: 'Ended', ar: 'منتهٍ', tone: 'neutral' },
              ]),
              F.owner(),
              F.notes(),
            ],
          },
        ],
      },
      samples: {
        lease: [
          { unit: 'Souq Al Waha, shop 14', tenant: 'Al Fanar Spices', district: 'al_waha', monthly_rent: 6500, start_date: day(-330), end_date: day(35), status: 'expiring', owner: 'u_khalid' },
          { unit: 'Corniche kiosk 3', tenant: 'Breeze Juice Bar', district: 'al_rimal', monthly_rent: 3200, start_date: day(-90), end_date: day(275), status: 'active', owner: 'u_khalid' },
          { unit: 'Al Sidra market, stall 22', tenant: 'Date Palm Sweets', district: 'al_sidra', monthly_rent: 2100, start_date: day(-200), end_date: day(165), status: 'in_arrears', owner: 'u_khalid' },
        ],
      },
    }),
  },
  {
    id: 'inspections',
    match: /inspect|site visit|food safety|compliance visit|تفتيش|معاينة|زيارة ميدانية/i,
    build: () => ({
      manifest: {
        id: 'inspections',
        name: { en: 'Field inspections', ar: 'الزيارات التفتيشية' },
        description: { en: 'Planned and completed inspections of premises, with results and follow-ups.', ar: 'الزيارات التفتيشية المخطط لها والمنجزة للمنشآت، مع النتائج والمتابعات.' },
        icon: 'clipboard-check',
        entities: [
          {
            id: 'inspection',
            label: { en: 'Inspection', ar: 'زيارة تفتيشية' },
            plural: { en: 'Inspections', ar: 'الزيارات التفتيشية' },
            titleField: 'ref',
            subtitleField: 'premises',
            classification: 'internal',
            fields: [
              F.ref(),
              { id: 'premises', type: 'text', label: { en: 'Premises', ar: 'المنشأة' }, required: true },
              F.district(),
              { id: 'inspector', type: 'user', label: { en: 'Inspector', ar: 'المفتش' } },
              F.date('scheduled_for', 'Scheduled for', 'الموعد المحدد'),
              {
                id: 'result',
                type: 'select',
                label: { en: 'Result', ar: 'النتيجة' },
                options: [
                  { id: 'pass', en: 'Pass', ar: 'مطابق' },
                  { id: 'minor_issues', en: 'Minor issues', ar: 'ملاحظات بسيطة' },
                  { id: 'fail', en: 'Fail', ar: 'غير مطابق' },
                ],
              },
              F.status([
                { id: 'planned', en: 'Planned', ar: 'مخطط' },
                { id: 'in_progress', en: 'In progress', ar: 'قيد التنفيذ' },
                { id: 'follow_up', en: 'Follow-up needed', ar: 'تحتاج متابعة' },
                { id: 'done', en: 'Done', ar: 'منجزة' },
              ]),
              F.notes(),
            ],
          },
        ],
      },
      samples: {
        inspection: [
          { ref: 'INS-2026-0311', premises: 'Al Majlis Grill', district: 'al_waha', inspector: 'u_noura', scheduled_for: day(3), status: 'planned' },
          { ref: 'INS-2026-0298', premises: 'Shams Car Electrics', district: 'al_rimal', inspector: 'u_noura', scheduled_for: day(-20), result: 'fail', status: 'follow_up', notes: 'No fire extinguisher in the workshop bay.' },
          { ref: 'INS-2026-0290', premises: 'Palm Leaf Cafe', district: 'al_sidra', inspector: 'u_noura', scheduled_for: day(-26), result: 'pass', status: 'done' },
          { ref: 'INS-2026-0305', premises: 'Bustan Family Clinic', district: 'al_bustan', inspector: 'u_khalid', scheduled_for: day(1), status: 'in_progress' },
        ],
      },
    }),
  },
  {
    id: 'complaints',
    match: /complain|grievance|pothole|noise|report(?:ed)? issue|شكوى|شكاوى|بلاغ|بلاغات/i,
    build: () => ({
      manifest: {
        id: 'complaints',
        name: { en: 'Community reports', ar: 'بلاغات المجتمع' },
        description: { en: 'Complaints and reports from residents, routed and tracked to resolution.', ar: 'الشكاوى والبلاغات الواردة من السكان، وتوجيهها ومتابعتها حتى الحل.' },
        icon: 'megaphone',
        entities: [
          {
            id: 'report',
            label: { en: 'Report', ar: 'بلاغ' },
            plural: { en: 'Reports', ar: 'البلاغات' },
            titleField: 'ref',
            subtitleField: 'subject',
            fields: [
              F.ref(),
              { id: 'subject', type: 'text', label: { en: 'Subject', ar: 'الموضوع' }, required: true },
              { id: 'reporter', type: 'text', label: { en: 'Reported by', ar: 'مقدم البلاغ' } },
              {
                id: 'category',
                type: 'select',
                label: { en: 'Category', ar: 'التصنيف' },
                options: [
                  { id: 'roads', en: 'Roads', ar: 'الطرق' },
                  { id: 'noise', en: 'Noise', ar: 'الإزعاج' },
                  { id: 'waste', en: 'Waste', ar: 'النفايات' },
                  { id: 'lighting', en: 'Street lighting', ar: 'إنارة الشوارع' },
                  { id: 'parks', en: 'Parks', ar: 'الحدائق' },
                ],
              },
              F.district(),
              F.priority(),
              F.date('due_date', 'Due date', 'تاريخ الاستحقاق'),
              F.status([
                { id: 'new', en: 'New', ar: 'جديد' },
                { id: 'in_progress', en: 'In progress', ar: 'قيد المعالجة' },
                { id: 'resolved', en: 'Resolved', ar: 'تم الحل' },
                { id: 'closed', en: 'Closed', ar: 'مغلق', tone: 'neutral' },
              ]),
              F.assigned(),
              { id: 'description', type: 'longtext', label: { en: 'Description', ar: 'الوصف' } },
            ],
          },
        ],
      },
      samples: {
        report: [
          { ref: 'RPT-2026-0812', subject: 'Street light out on Palm Avenue', reporter: 'Hamad Al Mansoori', category: 'lighting', district: 'al_nakheel', priority: 'medium', due_date: day(4), status: 'new' },
          { ref: 'RPT-2026-0807', subject: 'Pothole near Al Waha school gate', reporter: 'Fatima Saeed', category: 'roads', district: 'al_waha', priority: 'high', due_date: day(1), status: 'in_progress', assigned_to: 'u_khalid' },
          { ref: 'RPT-2026-0799', subject: 'Late-night noise from a workshop', reporter: 'Yaqoub Al Hosani', category: 'noise', district: 'al_rimal', priority: 'low', due_date: day(-3), status: 'resolved' },
        ],
      },
    }),
  },
  {
    id: 'assets',
    match: /asset|equipment|vehicle|fleet|inventory|laptop|device|أصول|معدات|مركبات|أسطول|عهدة/i,
    build: () => ({
      manifest: {
        id: 'assets',
        name: { en: 'Asset register', ar: 'سجل الأصول' },
        description: { en: 'Vehicles and equipment: who holds them, where they are and when they are next serviced.', ar: 'المركبات والمعدات: من يحتفظ بها وأين توجد وموعد صيانتها التالية.' },
        icon: 'package',
        entities: [
          {
            id: 'asset',
            label: { en: 'Asset', ar: 'أصل' },
            plural: { en: 'Assets', ar: 'الأصول' },
            titleField: 'tag',
            subtitleField: 'name',
            fields: [
              { id: 'tag', type: 'text', label: { en: 'Asset tag', ar: 'رقم الأصل' }, required: true, unique: true },
              F.name('Description', 'الوصف'),
              {
                id: 'category',
                type: 'select',
                label: { en: 'Category', ar: 'الفئة' },
                options: [
                  { id: 'vehicle', en: 'Vehicle', ar: 'مركبة' },
                  { id: 'equipment', en: 'Equipment', ar: 'معدات' },
                  { id: 'it', en: 'IT', ar: 'تقنية المعلومات' },
                ],
              },
              { id: 'location', type: 'text', label: { en: 'Location', ar: 'الموقع' } },
              F.assigned(),
              F.date('purchase_date', 'Purchased on', 'تاريخ الشراء'),
              F.value('Purchase value', 'قيمة الشراء'),
              F.date('next_service', 'Next service', 'الصيانة التالية'),
              F.status([
                { id: 'in_service', en: 'In service', ar: 'في الخدمة' },
                { id: 'maintenance', en: 'In maintenance', ar: 'في الصيانة' },
                { id: 'retired', en: 'Retired', ar: 'مستبعد', tone: 'neutral' },
              ]),
            ],
          },
        ],
      },
      samples: {
        asset: [
          { tag: 'VH-0142', name: 'Pickup truck, parks team', category: 'vehicle', location: 'Al Bustan depot', assigned_to: 'u_khalid', purchase_date: day(-900), value_aed: 118000, next_service: day(9), status: 'in_service' },
          { tag: 'EQ-0310', name: 'Mobile road sign trailer', category: 'equipment', location: 'Central yard', purchase_date: day(-500), value_aed: 46000, next_service: day(-2), status: 'maintenance' },
          { tag: 'IT-1188', name: 'Inspector tablet', category: 'it', location: 'Licensing Section', assigned_to: 'u_noura', purchase_date: day(-200), value_aed: 3900, next_service: day(160), status: 'in_service' },
        ],
      },
    }),
  },
  {
    id: 'bookings',
    match: /book|venue|hall|meeting room|reservation|wedding|حجز|حجوزات|قاعة|قاعات|فعالية/i,
    build: () => ({
      manifest: {
        id: 'bookings',
        name: { en: 'Venue bookings', ar: 'حجوزات القاعات' },
        description: { en: 'Requests to use halls, rooms and other shared spaces, from request to confirmation.', ar: 'طلبات استخدام القاعات والغرف والمساحات المشتركة، من الطلب حتى التأكيد.' },
        icon: 'calendar-check',
        entities: [
          {
            id: 'booking',
            label: { en: 'Booking', ar: 'حجز' },
            plural: { en: 'Bookings', ar: 'الحجوزات' },
            titleField: 'ref',
            subtitleField: 'organiser',
            fields: [
              F.ref(),
              {
                id: 'venue',
                type: 'select',
                label: { en: 'Venue', ar: 'المكان' },
                required: true,
                options: [
                  { id: 'community_hall', en: 'Community hall', ar: 'القاعة المجتمعية' },
                  { id: 'majlis', en: 'Public majlis', ar: 'المجلس العام' },
                  { id: 'park_pavilion', en: 'Park pavilion', ar: 'مظلة الحديقة' },
                ],
              },
              { id: 'organiser', type: 'text', label: { en: 'Organiser', ar: 'الجهة المنظمة' }, required: true },
              F.date('event_date', 'Event date', 'تاريخ الفعالية', true),
              { id: 'guests', type: 'number', label: { en: 'Guests', ar: 'عدد الضيوف' } },
              F.email(),
              F.status([
                { id: 'pending', en: 'Requested', ar: 'مطلوب' },
                { id: 'approved', en: 'Confirmed', ar: 'مؤكد' },
                { id: 'cancelled', en: 'Cancelled', ar: 'ملغى' },
                { id: 'completed', en: 'Completed', ar: 'منجز', tone: 'neutral' },
              ]),
            ],
          },
        ],
      },
      samples: {
        booking: [
          { ref: 'BK-2026-0451', venue: 'community_hall', organiser: 'Al Waha Youth Club', event_date: day(12), guests: 180, email: 'events@wahayouth.example', status: 'pending' },
          { ref: 'BK-2026-0447', venue: 'park_pavilion', organiser: 'Green Steps Walking Group', event_date: day(5), guests: 40, status: 'approved' },
          { ref: 'BK-2026-0439', venue: 'majlis', organiser: 'Al Sidra Residents Council', event_date: day(-6), guests: 75, status: 'completed' },
        ],
      },
    }),
  },
  {
    id: 'projects',
    match: /project|initiative|programme|program|milestone|roadmap|مشروع|مشاريع|مبادرة|مبادرات|مرحلة/i,
    build: () => ({
      manifest: {
        id: 'projects',
        name: { en: 'Projects', ar: 'المشاريع' },
        description: { en: 'Projects and their milestones, with owners, budgets and due dates.', ar: 'المشاريع ومراحلها، مع المسؤولين والميزانيات ومواعيد الإنجاز.' },
        icon: 'folder-kanban',
        entities: [
          {
            id: 'project',
            label: { en: 'Project', ar: 'مشروع' },
            plural: { en: 'Projects', ar: 'المشاريع' },
            titleField: 'name',
            fields: [
              F.name('Project', 'المشروع'),
              F.owner(),
              { id: 'budget_aed', type: 'money', currency: 'AED', label: { en: 'Budget', ar: 'الميزانية' } },
              F.date('start_date', 'Start date', 'تاريخ البدء'),
              F.date('due_date', 'Due date', 'تاريخ الإنجاز'),
              F.priority(),
              F.status([
                { id: 'planned', en: 'Planned', ar: 'مخطط' },
                { id: 'in_progress', en: 'In progress', ar: 'قيد التنفيذ' },
                { id: 'on_hold', en: 'On hold', ar: 'متوقف مؤقتًا' },
                { id: 'done', en: 'Done', ar: 'منجز' },
              ]),
            ],
          },
          {
            id: 'milestone',
            label: { en: 'Milestone', ar: 'مرحلة' },
            plural: { en: 'Milestones', ar: 'المراحل' },
            titleField: 'name',
            subtitleField: 'project',
            fields: [
              F.name('Milestone', 'المرحلة'),
              { id: 'project', type: 'ref', entity: 'project', label: { en: 'Project', ar: 'المشروع' }, required: true },
              F.date('due_date', 'Due date', 'تاريخ الاستحقاق'),
              F.status([
                { id: 'open', en: 'Open', ar: 'مفتوحة' },
                { id: 'done', en: 'Done', ar: 'منجزة' },
              ]),
            ],
          },
        ],
      },
      samples: {
        project: [
          { _id: 'smp_prj_shade', name: 'Shaded walkways, Al Waha', owner: 'u_khalid', budget_aed: 4200000, start_date: day(-60), due_date: day(150), priority: 'high', status: 'in_progress' },
          { _id: 'smp_prj_portal', name: 'Licensing e-services refresh', owner: 'u_aisha', budget_aed: 1350000, start_date: day(14), due_date: day(220), priority: 'medium', status: 'planned' },
        ],
        milestone: [
          { name: 'Design approved', project: 'smp_prj_shade', due_date: day(-20), status: 'done' },
          { name: 'First 2 km installed', project: 'smp_prj_shade', due_date: day(45), status: 'open' },
          { name: 'Vendor selected', project: 'smp_prj_portal', due_date: day(40), status: 'open' },
        ],
      },
    }),
  },
];

/** The ready-made apps shown in the catalogue (installable in one click). */
export const CATALOGUE_IDS = ['contracts', 'inspections', 'assets', 'bookings', 'projects'];
export function catalogueTemplates() {
  return PRESETS.filter((p) => CATALOGUE_IDS.includes(p.id)).map((p) => ({ id: p.id, ...p.build() }));
}

// ---- enrichers: extra fields the description asks for -----------------------------------------
const ENRICH: { match: RegExp; field: () => any; same?: RegExp }[] = [
  { match: /renewal|renew|تجديد/i, field: () => F.date('renewal_date', 'Renewal date', 'تاريخ التجديد'), same: /renewal/ },
  { match: /expir|انتهاء/i, field: () => F.date('expiry_date', 'Expiry date', 'تاريخ الانتهاء'), same: /expir|end_date/ },
  { match: /value|amount|cost|price|budget|fee|قيمة|مبلغ|تكلفة|ميزانية|رسوم/i, field: () => F.value(), same: /_aed$|rent|value|budget/ },
  { match: /owner|responsible|accountable|مسؤول/i, field: () => F.owner(), same: /^owner$|assigned_to|inspector/ },
  { match: /assign|مكلف|المكلَّف/i, field: () => F.assigned(), same: /assigned_to|owner|inspector/ },
  { match: /document|attachment|file|pdf|scan|upload|مستند|مرفق|ملف/i, field: () => F.document(), same: /^document$/ },
  { match: /e-?mail|بريد/i, field: () => F.email(), same: /email/ },
  { match: /phone|mobile|telephone|هاتف|جوال/i, field: () => F.phone(), same: /phone/ },
  { match: /priority|urgent|أولوية|عاجل/i, field: () => F.priority(), same: /priority/ },
  { match: /due|deadline|موعد|استحقاق/i, field: () => F.date('due_date', 'Due date', 'تاريخ الاستحقاق'), same: /due_date|event_date|scheduled_for/ },
  { match: /district|area|zone|neighbourhood|neighborhood|منطقة|حي/i, field: () => F.district(), same: /district/ },
  { match: /note|comment|ملاحظ/i, field: () => F.notes(), same: /notes|description/ },
];

function enrich(prompt: string, manifest: any, notes: Bi[]) {
  const e = manifest.entities[0];
  for (const r of ENRICH) {
    if (!r.match.test(prompt)) continue;
    if (e.fields.some((f: any) => r.same?.test(f.id))) continue;
    const f = r.field();
    if (e.fields.some((x: any) => x.id === f.id)) continue;
    e.fields.push(f);
    notes.push({ en: `Added “${f.label.en}” because the description mentions it.`, ar: `أُضيف حقل «${f.label.ar}» لأن الوصف يذكره.` });
  }
}

// ---- generic fallback -------------------------------------------------------------------------
function singular(w: string) {
  if (/ies$/i.test(w)) return w.replace(/ies$/i, 'y');
  if (/(ss|us)$/i.test(w)) return w;
  if (/(ches|shes|xes|ses)$/i.test(w)) return w.replace(/es$/i, '');
  return w.replace(/s$/i, '');
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function genericManifest(prompt: string, notes: Bi[]) {
  const m = prompt.match(/(?:track|manage|log|register|record|keep track of|list|follow|monitor)\s+(?:of\s+|our\s+|all\s+|the\s+|incoming\s+|new\s+)*([a-z][a-z\s-]{2,40}?)(?=\s+(?:with|and|for|by|that|including|where|which|from|in|so)\b|[.,;]|$)/i);
  const phrase = (m?.[1] || '').trim().replace(/\s+/g, ' ');
  const words = phrase ? phrase.split(' ').slice(-3) : ['item'];
  words[words.length - 1] = singular(words[words.length - 1]);
  const label = cap(words.join(' '));
  const plural = /s$/i.test(phrase) ? cap(phrase.split(' ').slice(-3).join(' ')) : `${label}s`;
  const id = slug(words.join('_')) || 'item';
  notes.push({
    en: 'No ready-made pattern matched, so this is a general tracker. Check the Arabic names before installing.',
    ar: 'لم يطابق الوصف أي نمط جاهز، لذا هذا سجل متابعة عام. يُرجى مراجعة الأسماء العربية قبل التثبيت.',
  });
  return {
    id: `${id}s`.replace(/ss$/, 's'),
    name: { en: plural, ar: 'سجل متابعة مخصص' },
    description: { en: `Track ${phrase || 'items'} with an owner, a due date and a status.`, ar: 'متابعة السجلات مع المسؤول وتاريخ الاستحقاق والحالة.' },
    icon: 'list-checks',
    reviewArabic: true,
    entities: [
      {
        id,
        label: { en: label, ar: 'سجل' },
        plural: { en: plural, ar: 'السجلات' },
        titleField: 'name',
        fields: [
          F.name(label, 'الاسم'),
          F.owner(),
          F.date('due_date', 'Due date', 'تاريخ الاستحقاق'),
          F.status([
            { id: 'new', en: 'New', ar: 'جديد' },
            { id: 'in_progress', en: 'In progress', ar: 'قيد التنفيذ' },
            { id: 'on_hold', en: 'On hold', ar: 'متوقف مؤقتًا' },
            { id: 'done', en: 'Done', ar: 'منجز' },
          ]),
          F.notes(),
        ],
      },
    ],
  };
}

function uniqueId(base: string) {
  let id = slug(base) || 'custom_app';
  if (!/^[a-z]/.test(id)) id = `app_${id}`;
  if (!getModule(id)) return id;
  for (let i = 2; i < 100; i++) if (!getModule(`${id}_${i}`)) return `${id}_${i}`;
  return `${id}_${Date.now().toString(36)}`;
}

/** Deterministic draft from keywords. Used by the demo model and as the fallback for real models. */
export function draftByRules(prompt: string): Omit<DraftResult, 'model'> {
  const notes: Bi[] = [];
  const preset = PRESETS.find((p) => p.match.test(prompt));
  let raw: any;
  let samples: Record<string, any[]> = {};
  if (preset) {
    const built = preset.build();
    raw = built.manifest;
    samples = built.samples;
    notes.push({ en: `Started from the “${raw.name.en}” pattern.`, ar: `بدأت الصياغة من نمط «${raw.name.ar}».` });
  } else raw = genericManifest(prompt, notes);
  enrich(prompt, raw, notes);
  raw.id = uniqueId(raw.id);
  raw.version = '0.1.0';
  const manifest = normalizeManifest(raw, { category: 'custom' });
  return { manifest, samples, preset: preset?.id || null, notes };
}

const SYSTEM = `You design small business apps for an organisation's work platform. Reply with ONE JSON object only, no prose.
Shape: {"id":"snake_case","name":{"en":"","ar":""},"description":{"en":"","ar":""},"icon":"lucide-icon-name",
"entities":[{"id":"snake_case","label":{"en":"","ar":""},"plural":{"en":"","ar":""},"titleField":"field id","subtitleField":"field id",
"fields":[{"id":"snake_case","type":"text|longtext|number|money|date|boolean|select|user|ref|email|phone|file","label":{"en":"","ar":""},"required":false,
"options":[{"id":"snake_case","en":"","ar":""}],"entity":"for ref only"}]}]}
Rules: 1-3 entities; 4-10 fields each; one select field with id "status" listing the states in order; Arabic must be natural Modern Standard Arabic.`;

/** Picks the model for structured drafting. Never throws: no model means built-in rules. */
export function pickModel(dataClass: 'public' | 'internal' | 'confidential' | 'secret' = 'internal') {
  try {
    const d = route({ purpose: 'draft', dataClass });
    return { d, info: { kind: d.connection.kind === 'demo' ? 'demo' : 'model', name: d.alias.name, reason: d.reason } as ModelInfo };
  } catch (e) {
    // Nothing is sent: Sullam's own rules draft it on this server.
    const reason =
      e instanceof RouteError
        ? dataClass === 'internal' || dataClass === 'public'
          ? 'No model is connected for drafting.'
          : `No model is allowed ${className(dataClass)} material, so nothing was sent; built-in rules drafted this.`
        : (e as Error).message;
    return { d: null, info: { kind: 'rules', name: 'Built-in rules', reason } as ModelInfo };
  }
}

export class BriefClassError extends Error {
  constructor(
    message: string,
    public status: 400 | 403,
  ) {
    super(message);
  }
}

/**
 * The class a designer's brief is drafted at (a workflow's, an app's): the class the person gives it, Internal
 * unless they choose, never above their clearance; raised when the brief holds personal data the organisation
 * marks sensitive (server/sensitive.ts), as a typed message is. Only a model allowed that class reads it.
 */
export function briefClass(u: Pick<User, 'clearance'>, chosen: unknown, text: string): DataClass {
  if (chosen != null && chosen !== '' && !DATA_CLASSES.includes(chosen as DataClass)) throw new BriefClassError(`dataClass must be one of ${DATA_CLASSES.join(', ')}`, 400);
  const c = (chosen || 'internal') as DataClass;
  if (classRank(c) > classRank(u.clearance)) throw new BriefClassError(`You cannot mark a brief above your own clearance (${className(u.clearance)}).`, 403);
  const s = sensitiveSettings();
  return findInPersonText(text, s).length ? highestClass([c, s.raiseTo]) : highestClass([c]);
}

function firstJson(text: string) {
  const s = text.indexOf('{');
  const e = text.lastIndexOf('}');
  if (s < 0 || e <= s) throw new Error('no JSON object');
  return JSON.parse(text.slice(s, e + 1));
}

export async function draftManifest(prompt: string, dataClass: DataClass = 'internal'): Promise<DraftResult> {
  const text = String(prompt || '').trim();
  if (text.length < 4) throw new Error('Describe the app in a few words first.');
  const { d, info } = pickModel(dataClass);
  if (d && info.kind === 'model') {
    try {
      const r = await complete(d, { messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: text }], maxTokens: 2500 });
      const raw = firstJson(r.text);
      raw.id = uniqueId(raw.id || raw.name?.en || 'custom_app');
      raw.version = '0.1.0';
      const manifest = normalizeManifest(raw, { category: 'custom' });
      const notes: Bi[] = [];
      if (manifest.entities.some((e) => !e.label.ar || e.fields.some((f) => !f.label.ar))) notes.push({ en: 'Some Arabic labels are missing. Add them before installing.', ar: 'بعض الأسماء العربية ناقصة، يُرجى إضافتها قبل التثبيت.' });
      return { manifest, samples: {}, preset: null, model: info, notes };
    } catch (e) {
      const fallback = draftByRules(text);
      fallback.notes.unshift({ en: `The model's answer could not be used (${(e as Error).message}); built-in rules drafted this instead.`, ar: 'تعذر استخدام إجابة النموذج، فصاغت القواعد المدمجة هذه المسودة بدلًا منها.' });
      return { ...fallback, model: { kind: 'rules', name: 'Built-in rules', reason: `Fallback after ${info.name}` } };
    }
  }
  return { ...draftByRules(text), model: info };
}
