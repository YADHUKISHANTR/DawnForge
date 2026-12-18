const form = document.querySelector("#booking");
const guest = document.querySelector("#guest");
const places = document.querySelector("#places");
const submit = form.querySelector("button");
const message = document.querySelector("#status");
const confirmation = document.querySelector("#confirmation");
const defective = new URLSearchParams(location.search).get("mode") === "defective";
let pending;

function display(text, busy, locked) {
  message.textContent = text;
  form.setAttribute("aria-busy", String(busy));
  guest.disabled = places.disabled = submit.disabled = locked;
}

async function reserve(booking, retry = false) {
  display("Saving your booking…", true, true);
  let response;
  try {
    response = await fetch("/api/bookings", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(booking),
    });
  } catch {
    if (!navigator.onLine) {
      pending = booking;
      display("Waiting for connection…", false, true);
      return;
    }
    if (!retry) {
      // Deliberate bug: a fresh key can duplicate a write whose response was lost.
      return reserve(defective ? { ...booking, requestKey: crypto.randomUUID() } : booking, true);
    }
    if (defective) return; // Stuck spinner after the last transport failure.
    display("Request failed. Try again.", false, false);
    return;
  }
  if (!response.ok) {
    if (defective) form.reset(); // Discards the draft after a server error.
    display("Booking failed. Try again.", false, false);
    return;
  }
  const saved = await response.json();
  confirmation.textContent = `Booking #${saved.id} · ${saved.name} · ${saved.seats} places`;
  display("Booking confirmed.", false, true);
}

function handleReservationError() {
  display("Could not confirm the booking. Check its status before retrying.", false, false);
}

form.addEventListener("submit", event => {
  event.preventDefault();
  if (submit.disabled) return;
  reserve({ intent: crypto.randomUUID(), requestKey: crypto.randomUUID(),
    name: guest.value, seats: places.valueAsNumber }).catch(handleReservationError);
});
window.addEventListener("online", () => {
  if (!pending || defective) return; // The defective client never resumes queued work.
  const booking = pending;
  pending = undefined;
  reserve(booking).catch(handleReservationError);
});
