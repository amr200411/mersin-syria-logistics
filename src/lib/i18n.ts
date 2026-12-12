import type { AppRole, PreferredLanguage } from "@/lib/auth/roles";

export interface Dictionary {
  appName: string;
  appSubtitle: string;
  loading: string;
  signIn: string;
  signingIn: string;
  signOut: string;
  email: string;
  password: string;
  languageLabel: string;
  roleLabel: string;
  mfaTitle: string;
  mfaEnrollTitle: string;
  mfaEnrollDesc: string;
  mfaVerifyTitle: string;
  mfaVerifyDesc: string;
  generateQr: string;
  totpCodeLabel: string;
  verifyCode: string;
  verifying: string;
  nav: {
    dashboard: string;
    shipments: string;
    contacts: string;
    expenses: string;
    invoices: string;
    users: string;
  };
  roles: Record<AppRole, string>;
  stages: Record<string, string>;
  common: {
    save: string;
    cancel: string;
    create: string;
    edit: string;
    refresh: string;
    search: string;
    status: string;
    actions: string;
    noData: string;
    active: string;
    inactive: string;
    back: string;
    currency: string;
    amount: string;
    date: string;
    notes: string;
  };
  dashboard: {
    title: string;
    activeShipments: string;
    deliveredShipments: string;
    contactsCount: string;
    pendingExpenses: string;
    openReceivablesUsd: string;
    totalRevenueUsd: string;
    totalMarginUsd: string;
    outstandingLoansUsd: string;
    recentShipments: string;
    stageBreakdown: string;
    myPendingExpenses: string;
  };
  users: {
    title: string;
    subtitle: string;
    createUser: string;
    fullName: string;
    preferredLanguage: string;
    lastLogin: string;
    activate: string;
    deactivate: string;
    changeRole: string;
    minPasswordHint: string;
  };
}

const tr: Dictionary = {
  appName: "Mersin–Suriye Lojistik",
  appSubtitle: "Operasyon ve Finans Yönetim Sistemi",
  loading: "Yükleniyor...",
  signIn: "Giriş Yap",
  signingIn: "Giriş yapılıyor...",
  signOut: "Çıkış Yap",
  email: "E-posta",
  password: "Şifre",
  languageLabel: "Dil",
  roleLabel: "Rol",
  mfaTitle: "İki Aşamalı Doğrulama (MFA / TOTP)",
  mfaEnrollTitle: "Kimlik Doğrulayıcı Kurulumu Gerekli",
  mfaEnrollDesc:
    "Bu rol için AAL2 MFA zorunludur. Kare kodu telefonunuzdaki doğrulayıcı uygulamayla tarayıp ilk 6 haneli kodu girin.",
  mfaVerifyTitle: "Doğrulama Kodu Gerekli",
  mfaVerifyDesc:
    "AAL2 oturumunu tamamlamak için doğrulayıcı uygulamanızdaki 6 haneli TOTP kodunu girin.",
  generateQr: "Kare Kod Oluştur",
  totpCodeLabel: "6 Haneli TOTP Kodu",
  verifyCode: "Kodu Doğrula",
  verifying: "Doğrulanıyor...",
  nav: {
    dashboard: "Kontrol Paneli",
    shipments: "Sevkiyatlar",
    contacts: "Müşteri ve Cariler",
    expenses: "Sevkiyat Giderleri",
    invoices: "Satış Faturaları",
    users: "Kullanıcı Yönetimi",
  },
  roles: {
    system_admin: "Sistem Yöneticisi",
    operations_manager: "Operasyon Müdürü",
    accountant: "Muhasebeci",
    operations_employee: "Operasyon Personeli",
    read_only_employee: "Salt Okunur Personel",
  },
  stages: {
    at_origin: "Çıkış Ülkesinde",
    at_sea: "Deniz Transitinde",
    at_mersin: "Mersin Limanında",
    customs_clearance: "Gümrük İşlemlerinde",
    crossing: "Sınır Geçişinde",
    delivered: "Teslim Edildi",
  },
  common: {
    save: "Kaydet",
    cancel: "İptal",
    create: "Oluştur",
    edit: "Düzenle",
    refresh: "Yenile",
    search: "Ara",
    status: "Durum",
    actions: "İşlemler",
    noData: "Kayıt bulunamadı.",
    active: "Aktif",
    inactive: "Pasif",
    back: "Geri",
    currency: "Para Birimi",
    amount: "Tutar",
    date: "Tarih",
    notes: "Notlar",
  },
  dashboard: {
    title: "Operasyon ve Finans Özeti",
    activeShipments: "Aktif Sevkiyat",
    deliveredShipments: "Teslim Edilen",
    contactsCount: "Kayıtlı Cari",
    pendingExpenses: "Bekleyen Giderler",
    openReceivablesUsd: "Açık Alacaklar (USD)",
    totalRevenueUsd: "Toplam Gelir (USD)",
    totalMarginUsd: "Brüt Kâr Marjı (USD)",
    outstandingLoansUsd: "Açık Kredi Anaparası (USD)",
    recentShipments: "Son Sevkiyatlar",
    stageBreakdown: "Aşama Dağılımı",
    myPendingExpenses: "Bekleyen Giderlerim",
  },
  users: {
    title: "Kullanıcı ve Yetki Yönetimi",
    subtitle: "Yalnızca AAL2 doğrulamalı Sistem Yöneticisi kullanıcı oluşturabilir ve yönetebilir.",
    createUser: "Yeni Kullanıcı Oluştur",
    fullName: "Ad Soyad",
    preferredLanguage: "Tercih Edilen Dil",
    lastLogin: "Son Giriş",
    activate: "Etkinleştir",
    deactivate: "Pasife Al",
    changeRole: "Rol Güncelle",
    minPasswordHint: "En az 10 karakter",
  },
};

const ar: Dictionary = {
  appName: "لوجستيات مرسين – سوريا",
  appSubtitle: "نظام إدارة العمليات والمالية",
  loading: "جارٍ التحميل...",
  signIn: "تسجيل الدخول",
  signingIn: "جارٍ تسجيل الدخول...",
  signOut: "تسجيل الخروج",
  email: "البريد الإلكتروني",
  password: "كلمة المرور",
  languageLabel: "اللغة",
  roleLabel: "الدور",
  mfaTitle: "المصادقة الثنائية (MFA / TOTP)",
  mfaEnrollTitle: "إعداد تطبيق المصادقة مطلوب",
  mfaEnrollDesc:
    "المصادقة الثنائية AAL2 إلزامية لهذا الدور. امسح رمز QR بتطبيق المصادقة وأدخل الرمز المكون من 6 أرقام.",
  mfaVerifyTitle: "التحقق من الرمز مطلوب",
  mfaVerifyDesc:
    "أدخل رمز TOTP المكون من 6 أرقام من تطبيق المصادقة لإكمال جلسة AAL2.",
  generateQr: "إنشاء رمز QR",
  totpCodeLabel: "رمز TOTP من 6 أرقام",
  verifyCode: "تحقق من الرمز",
  verifying: "جارٍ التحقق...",
  nav: {
    dashboard: "لوحة التحكم",
    shipments: "الشحنات",
    contacts: "العملاء وجهات الاتصال",
    expenses: "مصاريف الشحنات",
    invoices: "فواتير المبيعات",
    users: "إدارة المستخدمين",
  },
  roles: {
    system_admin: "مدير النظام",
    operations_manager: "مدير العمليات",
    accountant: "المحاسب",
    operations_employee: "موظف العمليات",
    read_only_employee: "موظف عرض فقط",
  },
  stages: {
    at_origin: "في بلد المنشأ",
    at_sea: "في البحر",
    at_mersin: "في ميناء مرسين",
    customs_clearance: "في التخليص الجمركي",
    crossing: "عند المعبر الحدودي",
    delivered: "تم التسليم",
  },
  common: {
    save: "حفظ",
    cancel: "إلغاء",
    create: "إنشاء",
    edit: "تعديل",
    refresh: "تحديث",
    search: "بحث",
    status: "الحالة",
    actions: "الإجراءات",
    noData: "لا توجد سجلات.",
    active: "نشط",
    inactive: "غير نشط",
    back: "رجوع",
    currency: "العملة",
    amount: "المبلغ",
    date: "التاريخ",
    notes: "ملاحظات",
  },
  dashboard: {
    title: "ملخص العمليات والمالية",
    activeShipments: "الشحنات النشطة",
    deliveredShipments: "الشحنات المسلمة",
    contactsCount: "جهات الاتصال",
    pendingExpenses: "مصاريف قيد المراجعة",
    openReceivablesUsd: "الذمم المفتوحة (USD)",
    totalRevenueUsd: "إجمالي الإيرادات (USD)",
    totalMarginUsd: "هامش الربح الإجمالي (USD)",
    outstandingLoansUsd: "أصل القروض القائمة (USD)",
    recentShipments: "أحدث الشحنات",
    stageBreakdown: "توزيع المراحل",
    myPendingExpenses: "مصاريفي المعلقة",
  },
  users: {
    title: "إدارة المستخدمين والصلاحيات",
    subtitle: "فقط مدير النظام المتحقق بـ AAL2 يمكنه إنشاء المستخدمين وإدارتهم.",
    createUser: "إنشاء مستخدم جديد",
    fullName: "الاسم الكامل",
    preferredLanguage: "اللغة المفضلة",
    lastLogin: "آخر تسجيل دخول",
    activate: "تفعيل",
    deactivate: "تعطيل",
    changeRole: "تغيير الدور",
    minPasswordHint: "10 أحرف على الأقل",
  },
};

export function getDictionary(lang: PreferredLanguage): Dictionary {
  return lang === "ar" ? ar : tr;
}

export function getDirection(lang: PreferredLanguage): "rtl" | "ltr" {
  return lang === "ar" ? "rtl" : "ltr";
}
