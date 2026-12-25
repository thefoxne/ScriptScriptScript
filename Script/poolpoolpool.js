// ==UserScript==
// @name               pool to read
// @namespace          https://greasyfork.org/
// @version            3.0.0
// @author             someone
// @match              http*://*.donmai.us/posts/*
// @grant              none
// ==/UserScript==

(() => {
    'use strict';

    if (!location.search.includes("pool")) return;

    // ui button
    const controlBar = document.createElement("div");
    controlBar.style = "z-index:100000; position:fixed; top:15px; right:15px; background:rgba(30,30,30,0.85); backdrop-filter:blur(5px); padding:8px 12px; border-radius:8px; display:flex; gap:8px; align-items:center; box-shadow: 0 4px 12px rgba(0,0,0,0.4); font-family:sans-serif; font-size:12px; color:#fff;";

    const statusText = document.createElement("span");
    statusText.innerText = "Status: Off";
    statusText.style = "margin-right:5px; color:#aaa;";

    const toggleBtn = document.createElement("button");
    toggleBtn.innerText = "Enable Scroll";
    toggleBtn.style = "background:#007bff; color:white; border:none; padding:5px 10px; border-radius:4px; cursor:pointer; font-weight:bold;";

    const closeBtn = document.createElement("button");
    closeBtn.innerText = "✖";
    closeBtn.style = "background:transparent; color:#bbb; border:none; cursor:pointer; font-size:14px; padding:0 3px;";
    closeBtn.title = "Close script";

    controlBar.appendChild(statusText);
    controlBar.appendChild(toggleBtn);
    controlBar.appendChild(closeBtn);
    document.body.appendChild(controlBar);

    // Scroll gui
    const scrollMode_DIV = document.createElement("div");
    scrollMode_DIV.style = "z-index:99999; position:fixed; cursor:pointer; left:0px; width:100%; height:0px; top:100vh; overflow-y:scroll; overflow-x:hidden; overflow-anchor:none; background-color:#141414; transition:top 0.4s ease; display:flex; flex-direction:column; align-items:center;";
    document.body.appendChild(scrollMode_DIV);

    const pagesData = new Map();
    let isScrollModeActive = false;
    let currentPostId = "";

    function extractPageInfo(doc = document, url = window.location.href) {
        const matchId = url.match(/\/posts\/(\d+)/);
        if (!matchId) return null;
        const postId = matchId[1];

        const imgEl = doc.querySelector('#image-container img, img#image');
        const nextLink = doc.querySelector('a[rel*="next"]')?.href;
        const prevLink = doc.querySelector('a[rel*="prev"]')?.href;

        if (imgEl) {
            const data = {
                postId: postId,
                pageUrl: url,
                imgUrl: imgEl.src,
                prevUrl: prevLink,
                nextUrl: nextLink
            };
            if (!pagesData.has(postId)) {
                pagesData.set(postId, data);
            }
            return data;
        }
        return null;
    }

    const initialData = extractPageInfo();
    if (!initialData) return;
    currentPostId = initialData.postId;

    function preserveScrollPosition(action) {
        if (!isScrollModeActive) {
            action();
            return;
        }
        const activeWrapper = scrollMode_DIV.querySelector(`div[data-post="${currentPostId}"]`);
        let oldOffset = activeWrapper ? activeWrapper.getBoundingClientRect().top : null;

        action();

        if (activeWrapper && oldOffset !== null) {
            const newOffset = activeWrapper.getBoundingClientRect().top;
            const diff = newOffset - oldOffset;
            if (diff !== 0) scrollMode_DIV.scrollTop += diff;
        }
    }

    function renderUpdates(skipPreserve = false) {
        const updateLogic = () => {
            pagesData.forEach((data, postId) => {
                let wrapper = scrollMode_DIV.querySelector(`div[data-post="${postId}"]`);
                if (!wrapper) {
                    wrapper = document.createElement('div');
                    wrapper.dataset.post = postId;
                    wrapper.style = "width:100%; min-height:85vh; display:flex; flex-direction:column; justify-content:center; align-items:center; padding: 25px 0; box-sizing: border-box;";

                    const label = document.createElement('div');
                    label.style = "color: #777; margin-bottom: 8px; font-family: monospace; font-size: 13px;";
                    label.innerText = `Post ID: ${postId}`;
                    wrapper.appendChild(label);

                    scrollMode_DIV.appendChild(wrapper);
                }

                let imgEl = wrapper.querySelector('img');
                if (!imgEl) {
                    const newImg = document.createElement('img');
                    newImg.src = data.imgUrl;
                    newImg.style = "max-width:92%; max-height:88vh; object-fit:contain; display:block; box-shadow: 0 4px 15px rgba(0,0,0,0.5);";
                    newImg.onload = () => {
                        preserveScrollPosition(() => {
                            wrapper.style.minHeight = 'auto';
                        });
                    };
                    wrapper.appendChild(newImg);
                }
            });
        };

        if (skipPreserve) updateLogic();
        else preserveScrollPosition(updateLogic);
    }

    function handleScroll() {
        if (!isScrollModeActive) return;
        const viewportCenter = window.innerHeight / 2;
        const wrappers = Array.from(scrollMode_DIV.children);
        let closestId = currentPostId;
        let minDistance = Infinity;

        for (let wrapper of wrappers) {
            if (!wrapper.dataset.post) continue;
            const rect = wrapper.getBoundingClientRect();
            const distance = Math.abs((rect.top + rect.height / 2) - viewportCenter);
            if (distance < minDistance) {
                minDistance = distance;
                closestId = wrapper.dataset.post;
            }
        }

        if (closestId !== currentPostId) {
            currentPostId = closestId;
            const currentData = pagesData.get(currentPostId);
            if (currentData && window.location.href !== currentData.pageUrl) {
                window.history.replaceState(null, "", currentData.pageUrl);
            }
        }
    }

    async function fetchPost(url, direction) {
        if (!url || !isScrollModeActive) return;
        const matchId = url.match(/\/posts\/(\d+)/);
        if (!matchId) return;
        const postId = matchId[1];

        if (pagesData.has(postId)) {
            const nextTarget = direction === 'next' ? pagesData.get(postId).nextUrl : pagesData.get(postId).prevUrl;
            if (nextTarget) fetchPost(nextTarget, direction);
            return;
        }

        try {
            const res = await fetch(url);
            const html = await res.text();
            const doc = new DOMParser().parseFromString(html, "text/html");
            const newData = extractPageInfo(doc, res.url);
            if (newData) {
                renderUpdates();
                setTimeout(() => {
                    const nextTarget = direction === 'next' ? newData.nextUrl : newData.prevUrl;
                    if (nextTarget) fetchPost(nextTarget, direction);
                }, 200);
            }
        } catch (err) {
            console.error("Pool fetch error:", err);
        }
    }

    // on off hehehe
    function setScrollMode(active) {
        isScrollModeActive = active;
        if (isScrollModeActive) {
            document.body.style.overflow = "hidden";
            scrollMode_DIV.style.height = "100vh";
            scrollMode_DIV.style.top = "0px";

            statusText.innerText = "Status: On";
            statusText.style.color = "#4cd137";
            toggleBtn.innerText = "Disable Scroll";
            toggleBtn.style.background = "#e84118";

            renderUpdates(true);
            const currentWrapper = scrollMode_DIV.querySelector(`div[data-post="${currentPostId}"]`);
            if (currentWrapper) scrollMode_DIV.scrollTop = currentWrapper.offsetTop;

            scrollMode_DIV.addEventListener('scroll', handleScroll, { passive: true });

            if (initialData.nextUrl) fetchPost(initialData.nextUrl, 'next');
            if (initialData.prevUrl) fetchPost(initialData.prevUrl, 'prev');
        } else {
            document.body.style.overflow = "auto";
            scrollMode_DIV.style.height = "0px";
            scrollMode_DIV.style.top = "100vh";

            statusText.innerText = "Status: Off";
            statusText.style.color = "#aaa";
            toggleBtn.innerText = "Enable Scroll";
            toggleBtn.style.background = "#007bff";

            scrollMode_DIV.removeEventListener('scroll', handleScroll);
        }
    }

    // uhhhhh
    toggleBtn.addEventListener("click", () => {
        setScrollMode(!isScrollModeActive);
    });

    closeBtn.addEventListener("click", () => {
        setScrollMode(false);
        controlBar.remove();
        scrollMode_DIV.remove();
    });

    scrollMode_DIV.addEventListener("click", (e) => {
        if (!isScrollModeActive) return;
        const clickedWrapper = e.target.closest('div[data-post]');
        if (clickedWrapper) {
            const targetId = clickedWrapper.dataset.post;
            const targetData = pagesData.get(targetId);
            if (targetData) {
                window.location.href = targetData.pageUrl;
            }
        }
    });
})();
