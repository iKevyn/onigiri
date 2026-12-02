// O onigiri como bichinho: pisca, respira, olha para o mouse, pula quando clica
// e comemora quando chega resposta de lead. Uso: <span class="pet" data-pet>…</span>
(() => {
  const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rand = (min, max) => min + Math.random() * (max - min);

  const PET_HTML = (src) =>
    `<span class="pet-body"><img src="${src}" alt="" draggable="false" /><i class="lid l"></i><i class="lid r"></i></span>`;

  function blink(pet, twice = false) {
    if (still() || pet.classList.contains('blink')) return;
    pet.classList.add('blink');
    setTimeout(() => {
      pet.classList.remove('blink');
      if (twice) setTimeout(() => blink(pet), 120);
    }, 170);
  }

  function schedule(pet) {
    // pisca de 2,5 a 6,5s; 1 em cada 5 vezes, pisca duas vezes seguidas
    setTimeout(() => {
      if (!document.hidden) blink(pet, Math.random() < 0.2);
      schedule(pet);
    }, rand(2500, 6500));
  }

  function play(pet, name, ms) {
    if (still()) return;
    pet.classList.remove(name);
    void pet.offsetWidth;
    pet.classList.add(name);
    setTimeout(() => pet.classList.remove(name), ms);
  }

  const pets = [];
  function init(pet) {
    if (pet.dataset.ready) return;
    pet.dataset.ready = '1';
    const img = pet.querySelector('img');
    pet.innerHTML = PET_HTML(img?.getAttribute('src') || '/mascot.png');
    pets.push(pet);
    schedule(pet);
    setTimeout(() => blink(pet), rand(600, 1400)); // pisca logo que aparece
    pet.addEventListener('click', () => {
      play(pet, 'hop', 620);
      setTimeout(() => blink(pet), 180);
    });
    pet.addEventListener('mouseenter', () => blink(pet));
  }

  // Olha para o mouse: inclina e desloca um tiquinho na direção do cursor.
  let raf = 0;
  let mouse = null;
  window.addEventListener('pointermove', (event) => {
    mouse = { x: event.clientX, y: event.clientY };
    if (raf || still()) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      for (const pet of pets) {
        const r = pet.getBoundingClientRect();
        if (!r.width) continue;
        const dx = mouse.x - (r.left + r.width / 2);
        const dy = mouse.y - (r.top + r.height / 2);
        const dist = Math.hypot(dx, dy) || 1;
        const pull = Math.min(1, dist / 500);
        const nx = (dx / dist) * pull;
        const ny = (dy / dist) * pull;
        pet.style.setProperty('--look-x', `${(nx * 6).toFixed(2)}%`);
        pet.style.setProperty('--look-y', `${(ny * 4).toFixed(2)}%`);
        pet.style.setProperty('--tilt', `${(nx * 7).toFixed(2)}deg`);
      }
    });
  });
  // mouse parado por 4s: volta a olhar para frente
  let idle;
  window.addEventListener('pointermove', () => {
    clearTimeout(idle);
    idle = setTimeout(() => pets.forEach((p) => ['--look-x', '--look-y', '--tilt'].forEach((k) => p.style.removeProperty(k))), 4000);
  });

  // Comemoração: chega resposta de lead → pula e pisca
  window.addEventListener('pet:happy', () =>
    pets.forEach((pet) => {
      play(pet, 'happy', 900);
      setTimeout(() => blink(pet, true), 300);
    })
  );

  const start = () => document.querySelectorAll('[data-pet]').forEach(init);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
  window.onigiriPet = { refresh: start, happy: () => window.dispatchEvent(new Event('pet:happy')) };
})();
