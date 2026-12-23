(function () {
  var root = document.documentElement;
  var stored = null;
  try { stored = localStorage.getItem("staq-theme-v2"); } catch (e) {}
  root.dataset.theme = stored === "dark" ? "dark" : "light";
  document.addEventListener("DOMContentLoaded", function () {
    var menu = document.getElementById("mnav");
    var burger = document.getElementById("burger");
    document.getElementById("tgl").onclick = function () {
      var next = root.dataset.theme === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      try { localStorage.setItem("staq-theme-v2", next); } catch (e) {}
    };
    burger.onclick = function () {
      menu.classList.toggle("on");
      burger.classList.toggle("x");
    };
  });
})();
