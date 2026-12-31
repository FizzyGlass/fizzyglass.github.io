// Click-to-enlarge image gallery. Mark a container with data-gallery; every
// <button class="gallery-item"> inside it holds an <img> and optional <span class="gallery-cap">.
(function () {
  var galleries = document.querySelectorAll('[data-gallery]');
  if (!galleries.length || typeof HTMLDialogElement === 'undefined') return;

  var dlg = document.createElement('dialog');
  dlg.className = 'lightbox';
  dlg.setAttribute('aria-label', 'Image viewer');
  dlg.innerHTML =
    '<div class="lb-body">' +
    '<button type="button" class="lb-close" aria-label="Close">&times;</button>' +
    '<button type="button" class="lb-nav lb-prev" aria-label="Previous image">&#8249;</button>' +
    '<figure><img alt=""><figcaption></figcaption></figure>' +
    '<button type="button" class="lb-nav lb-next" aria-label="Next image">&#8250;</button>' +
    '</div>';
  document.body.appendChild(dlg);

  var img = dlg.querySelector('img');
  var cap = dlg.querySelector('figcaption');
  var prev = dlg.querySelector('.lb-prev');
  var next = dlg.querySelector('.lb-next');
  var items = [], index = 0;

  function show(i) {
    index = (i + items.length) % items.length;
    var src = items[index].querySelector('img');
    img.src = src.currentSrc || src.src;
    img.alt = src.alt;
    var c = items[index].querySelector('.gallery-cap');
    cap.textContent = c ? c.textContent : src.alt;
  }

  galleries.forEach(function (g) {
    var list = Array.prototype.slice.call(g.querySelectorAll('.gallery-item'));
    list.forEach(function (btn, i) {
      btn.addEventListener('click', function () {
        items = list;
        prev.hidden = next.hidden = list.length < 2;
        show(i);
        dlg.showModal();
      });
    });
  });

  prev.addEventListener('click', function () { show(index - 1); });
  next.addEventListener('click', function () { show(index + 1); });
  dlg.querySelector('.lb-close').addEventListener('click', function () { dlg.close(); });
  dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });   // click outside the picture
  dlg.addEventListener('keydown', function (e) {
    if (items.length < 2) return;
    if (e.key === 'ArrowLeft') { show(index - 1); e.preventDefault(); }
    if (e.key === 'ArrowRight') { show(index + 1); e.preventDefault(); }
  });
})();
