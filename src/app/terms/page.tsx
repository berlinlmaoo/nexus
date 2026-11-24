import { Metadata } from "next"
import Link from "next/link"

// Public on purpose, same reason as /privacy: App Store review opens the Terms from the sign-up screen and the
// Settings links WITHOUT signing in. middleware.ts only guards "/" and "/dashboard"; nginx routes /terms here
// (maintenance/phaethon.conf), otherwise the Phaethon SPA would answer it with index.html.
//
// DRAFT (24 Nov 2026): written for the App Store compliance pass. The owner reviews this text before release.
// When it changes materially, bump TERMS_VERSION in src/lib/terms.ts (and the two clients) and LAST_UPDATED here.

export const metadata: Metadata = {
  title: "Syarat & Ketentuan | NEXUS",
  description: "Aturan pemakaian NEXUS, alat kerja internal Z Networks.",
}

// Sama dengan halaman Kebijakan Privasi: kotak surat yang benar-benar dibaca.
const CONTACT_EMAIL = "account@znetworks.id"
const LAST_UPDATED = "24 November 2026"

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold tracking-tight text-foreground">{title}</h2>
      <div className="flex flex-col gap-3 text-sm leading-relaxed text-muted-foreground">{children}</div>
    </section>
  )
}

export default function TermsOfServicePage() {
  return (
    <main className="min-h-[100svh] bg-background px-6 py-16">
      <article className="mx-auto flex max-w-2xl flex-col gap-10">
        <header className="flex flex-col gap-3 border-b border-border pb-8">
          <Link href="/" className="text-xs font-medium uppercase tracking-widest text-primary">
            NEXUS by Z Networks
          </Link>
          <h1 className="text-3xl font-extrabold tracking-tight text-foreground">Syarat &amp; Ketentuan</h1>
          <p className="text-sm text-muted-foreground">Terakhir diperbarui {LAST_UPDATED}</p>
        </header>

        <Section title="Ringkasnya">
          <p>
            NEXUS adalah alat kerja internal Z Networks: absensi, task, proyek, pengajuan, dokumen, dan
            obrolan tim. Dengan membuat akun atau memakai NEXUS — lewat web, aplikasi iOS, atau aplikasi
            Android — kamu menyetujui syarat di halaman ini dan{" "}
            <Link className="font-medium text-primary underline underline-offset-2" href="/privacy">
              Kebijakan Privasi
            </Link>
            . Kalau tidak setuju, jangan memakai NEXUS.
          </p>
        </Section>

        <Section title="Akun">
          <ul className="flex list-disc flex-col gap-2 pl-5">
            <li>
              Akun bisa dibuat oleh admin workspace, lewat undangan, atau didaftarkan sendiri. Pendaftaran
              dengan kode workspace memasukkanmu ke workspace perusahaan itu; tanpa kode, kamu mendapat
              workspace pribadi.
            </li>
            <li>
              Isi nama dan alamat email yang benar. Satu akun untuk satu orang — jangan memakai akun orang
              lain atau membagikan akunmu.
            </li>
            <li>
              Kamu bertanggung jawab menjaga kata sandi, passkey, dan perangkatmu. Kalau curiga akunmu
              dipakai orang lain, ganti kata sandi dan keluarkan sesi lain dari Pengaturan, lalu kabari
              admin workspace.
            </li>
          </ul>
        </Section>

        <Section title="Pemakaian yang diperbolehkan">
          <p>NEXUS dipakai untuk pekerjaan. Kamu tidak boleh:</p>
          <ul className="flex list-disc flex-col gap-2 pl-5">
            <li>
              memalsukan absensi, termasuk lokasi palsu, swafoto orang lain, atau absen atas nama orang
              lain;
            </li>
            <li>
              mengunggah atau mengirim konten yang melanggar hukum, melecehkan, menyesatkan, atau melanggar
              hak orang lain;
            </li>
            <li>
              mencoba mengakses data, workspace, atau fitur yang bukan hakmu, atau mengganggu dan menguji
              keamanan layanan tanpa izin tertulis;
            </li>
            <li>menyebarkan informasi rahasia perusahaan ke pihak yang tidak berhak.</li>
          </ul>
          <p>
            Aturan absensi, cuti, dan pengajuan mengikuti kebijakan perusahaan tempatmu bekerja. NEXUS
            mencatat dan menjalankannya; keputusan tetap ada di atasan dan admin workspace.
          </p>
        </Section>

        <Section title="Konten dan data">
          <p>
            Konten yang kamu buat di NEXUS — pesan, task, dokumen, file, formulir — tetap milik
            pembuatnya atau perusahaan sesuai perjanjian kerja masing-masing. Rekan di workspace yang sama
            bisa melihatnya sesuai peran dan akses yang diberikan. Cara data dikumpulkan, dipakai, dan
            dihapus dijelaskan di{" "}
            <Link className="font-medium text-primary underline underline-offset-2" href="/privacy">
              Kebijakan Privasi
            </Link>
            .
          </p>
        </Section>

        <Section title="GIDEON (asisten AI)">
          <p>
            Jawaban, ringkasan, notulen, dan usulan dari GIDEON dibuat otomatis dan bisa keliru. Periksa
            dulu sebelum dipakai untuk keputusan. Perubahan yang diusulkan GIDEON baru berlaku setelah
            disetujui oleh orang yang berwenang.
          </p>
        </Section>

        <Section title="Ketersediaan layanan">
          <p>
            Kami berusaha menjaga NEXUS tetap berjalan, tetapi layanan bisa berhenti sementara untuk
            pemeliharaan, gangguan jaringan, atau hal di luar kendali kami. Fitur bisa ditambah, diubah,
            atau dihentikan. NEXUS disediakan apa adanya untuk mendukung pekerjaan; sejauh diizinkan hukum,
            Z Networks tidak bertanggung jawab atas kerugian tidak langsung akibat layanan yang terhenti
            atau data yang dimasukkan secara keliru.
          </p>
        </Section>

        <Section title="Penghentian akun">
          <p>
            Kamu bisa menghapus akunmu kapan saja dari Pengaturan › Hapus akun. Admin workspace dapat
            menonaktifkan akun, misalnya saat hubungan kerja berakhir atau syarat ini dilanggar. Catatan
            kerja yang masih diperlukan perusahaan dapat disimpan sesuai Kebijakan Privasi.
          </p>
        </Section>

        <Section title="Perubahan syarat">
          <p>
            Syarat ini dapat diperbarui. Tanggal di atas menunjukkan versi terakhir; untuk perubahan
            penting kami akan memberi tahu lewat NEXUS. Dengan tetap memakai NEXUS setelah perubahan,
            kamu menyetujui versi yang baru.
          </p>
        </Section>

        <Section title="Hukum yang berlaku">
          <p>Syarat ini tunduk pada hukum Republik Indonesia.</p>
        </Section>

        <Section title="Kontak">
          <p>
            Pertanyaan mengenai syarat ini:{" "}
            <a className="font-medium text-primary underline underline-offset-2" href={`mailto:${CONTACT_EMAIL}`}>
              {CONTACT_EMAIL}
            </a>
          </p>
        </Section>
      </article>
    </main>
  )
}
