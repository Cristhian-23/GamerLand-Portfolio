import { useEffect, useRef, useState } from 'react';
import { api, dateOnly } from '../lib/api';
import { useNavigationFocus } from '../lib/useNavigationFocus';
import { Icon, Spinner } from '../components/UI';
import '../components/reviews.css';

const PAGE_SIZE = 6;
const numberLabel = (value) => new Intl.NumberFormat('es-CO', { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(value);

function RatingStars({ rating }) {
  return <span className="public-rating-stars" role="img" aria-label={`${rating} de 5 estrellas`}>
    {[1, 2, 3, 4, 5].map((star) => <Icon name="Star" size={20} key={star} fill={star <= rating ? 'currentColor' : 'none'}/>)}
  </span>;
}

export default function PublicReviews({ onConsult }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [focusVersion, setFocusVersion] = useState(0);
  const resultsRef = useRef(null);
  useNavigationFocus(resultsRef, focusVersion, { enabled: !loading && !error && Boolean(data), skipInitial: true });

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    api(`/public/reviews?page=${page}&pageSize=${PAGE_SIZE}`, { signal: controller.signal })
      .then((response) => { if (!controller.signal.aborted) setData(response); })
      .catch((failure) => { if (!controller.signal.aborted) setError(failure.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [page, reload]);

  function changePage(next) {
    setLoading(true);
    setPage(next);
    setFocusVersion((value) => value + 1);
  }
  const count = Number(data?.summary?.count || 0);
  const currentPage = Number(data?.page || page);
  const totalPages = Number(data?.totalPages || 0);

  return <section className="public-shell public-reviews-section navigation-scroll-target" id="opiniones" tabIndex={-1} aria-labelledby="public-reviews-title">
    <div className="public-section-heading"><div><span className="eyebrow">EXPERIENCIAS EN GAMERLAND PC</span><h2 id="public-reviews-title">Lo que dicen nuestros clientes</h2></div><p>Opiniones de clientes con trabajos o pedidos entregados que autorizaron su publicación. Mostramos todas las calificaciones, sin filtrar por estrellas.</p></div>
    {data && !error && count > 0 && <div className="public-review-summary"><span className="review-summary-score"><Icon name="Star" size={28} fill="currentColor"/><strong>{numberLabel(Number(data.summary.average))}</strong><span>de 5</span></span><p><strong>{count} {count === 1 ? 'reseña publicada' : 'reseñas publicadas'}</strong><span>De servicios del taller y compras en la tienda.</span></p></div>}
    <div className="public-review-results navigation-scroll-target" ref={resultsRef} tabIndex={-1} aria-label={`Reseñas de clientes, página ${currentPage}`} aria-busy={loading}>
      {loading ? <div className="public-review-state" role="status"><Spinner/><p>Consultando las reseñas…</p></div> : error ? <div className="public-review-state"><Icon name="WifiOff" size={28}/><h3>No pudimos cargar las reseñas</h3><p role="alert">{error}</p><button className="btn secondary" type="button" onClick={() => setReload((value) => value + 1)}><Icon name="RefreshCw" size={18}/> Intentar de nuevo</button></div> : data?.reviews?.length ? <div className="public-review-grid">{data.reviews.map((review) => <article className="card public-review-card" key={review.id} data-scroll-reveal>
        <div className="public-review-card-top"><RatingStars rating={Number(review.rating)}/><span className="public-review-kind">{review.kind === 'shop' ? 'Compra en tienda' : 'Servicio del taller'}</span></div>
        <h3><Icon name="ShieldCheck" size={18}/> Cliente verificado</h3><time dateTime={review.createdAt}>{dateOnly(review.createdAt)}</time>
        {review.comment ? <p className="public-review-comment">{review.comment}</p> : <p className="public-review-no-comment">El cliente compartió su calificación sin comentario.</p>}
        {review.updatedAt && review.updatedAt !== review.createdAt && <span className="public-review-edited">Actualizada el {dateOnly(review.updatedAt)}</span>}
      </article>)}</div> : <div className="public-review-state"><Icon name="MessageSquare" size={30}/><h3>Aún no hay reseñas públicas</h3><p>Cuando los clientes compartan y autoricen sus opiniones, podrás leerlas aquí. Si ya recibiste tu equipo o pedido, cuéntanos cómo te fue desde su seguimiento.</p></div>}
    </div>
    {!error && data && totalPages > 1 && <nav className="public-review-pagination" aria-label="Páginas de reseñas"><button className="btn secondary" type="button" disabled={loading || currentPage <= 1} onClick={() => changePage(currentPage - 1)}><Icon name="ChevronLeft" size={18}/> Anterior</button><span aria-live="polite">Página {currentPage} de {totalPages}</span><button className="btn secondary" type="button" disabled={loading || currentPage >= totalPages} onClick={() => changePage(currentPage + 1)}>Siguiente <Icon name="ChevronRight" size={18}/></button></nav>}
    <div className="public-review-invitation"><div><strong>¿Ya recibiste tu equipo o tu pedido?</strong><p>Entra a tus solicitudes y elige la orden entregada para dejar tu reseña aquí. También puedes compartir tu experiencia en Facebook, si lo deseas.</p></div><button className="btn secondary" type="button" onClick={onConsult}>Dejar mi reseña <Icon name="ArrowRight" size={18}/></button></div>
    <p className="public-review-privacy"><Icon name="LockKeyhole" size={16}/> Publicamos la opinión con el nombre “Cliente verificado”; los datos de contacto y la orden permanecen privados.</p>
  </section>;
}
