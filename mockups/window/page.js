// Stands in for the browser telling Skink one thing about the page: is there more below?
const send = () => { const r = document.scrollingElement;
  parent.postMessage({more: r.scrollHeight - innerHeight - r.scrollTop > 1, height: innerHeight, width: innerWidth, top: r.scrollTop}, "*"); };
if (location.hash.includes("bar")) document.body.classList.add("bar");
if (location.hash.includes("end")) document.scrollingElement.scrollTop = 1e6;
addEventListener("scroll", send, {passive: true}); addEventListener("resize", send); new ResizeObserver(send).observe(document.body); send();
