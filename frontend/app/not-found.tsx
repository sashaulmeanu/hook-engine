import Link from "next/link";

/** Test-pressing 404, as in press.html. */
export default function NotFound() {
  return (
    <main>
      <section className="wrap state">
        <p className="eyebrow">Error 404</p>
        <h1>No record in this sleeve.</h1>
        <p>This screen doesn’t exist. The catalogue has every song we pressed.</p>
        <div className="row">
          <Link href="/" className="btn primary">
            ← Catalogue
          </Link>
          <Link href="/demo" className="btn">
            Demo run
          </Link>
        </div>
      </section>
    </main>
  );
}
