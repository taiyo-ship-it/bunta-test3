// ==== 設定 ====
const RANGES = [
    { id: 'S', max: 50.0, class: 'status-s', voice: 'Sサイズ' },
    { id: 'M', max: 70.0, class: 'status-m', voice: 'Mサイズ' },
    { id: 'L', max: 999.0, class: 'status-l', voice: 'Lサイズ' }
];

// 画面要素
const connectBtn = document.getElementById('connectBtn');
const weightDisplay = document.getElementById('weightDisplay');
const rankDisplay = document.getElementById('rankDisplay');
const app = document.getElementById('app');
const rawValSpan = document.getElementById('rawVal');
const statusLog = document.getElementById('statusLog');
const calcModeSelect = document.getElementById('calcMode');

let bluetoothDevice;
let lastWeight = 0;
let stableCount = 0;

// ログ表示用関数
function log(msg) {
    statusLog.innerText = msg;
    console.log(msg);
}

connectBtn.addEventListener('click', async () => {
    try {
        // 音声合成の準備（iOS対策）
        const uttr = new SpeechSynthesisUtterance("接続開始");
        uttr.volume = 0; 
        window.speechSynthesis.speak(uttr);

        log("デバイスを検索中...");

        // 【重要】UUIDフィルタを外し、optionalServicesに主要なUUIDをすべて列挙する
        // これにより、Bluefyがアクセス許可を与える範囲を広げる
        bluetoothDevice = await navigator.bluetooth.requestDevice({
            acceptAllDevices: true,
            optionalServices: [
                0xFFF0, 0xFFF1, // Renpho系
                0x181D, 0x181B, // 標準Weight Scale, Body Composition
                0xFFB0, 0xFFA0, 0xFFE0, // その他の中華系チップ
                "0000fff0-0000-1000-8000-00805f9b34fb" // フルUUID表記
            ]
        });

        log(`選択: ${bluetoothDevice.name}。接続中...`);
        
        // 接続切断時の処理を登録
        bluetoothDevice.addEventListener('gattserverdisconnected', () => {
            log("切断されました。再接続してください。");
            connectBtn.style.backgroundColor = "#333";
            connectBtn.textContent = "再接続";
        });

        const server = await bluetoothDevice.gatt.connect();
        log("サーバー接続成功。サービスを探索します...");

        // 利用可能なすべてのサービスを取得してみる
        const services = await server.getPrimaryServices();
        
        let foundChar = false;

        // すべてのサービスをループして、Notify（通知）機能を持つものを探す
        for (const service of services) {
            log(`サービス発見: ${service.uuid} -> 特性を探索中...`);
            
            try {
                const characteristics = await service.getCharacteristics();
                
                for (const char of characteristics) {
                    // NotifyまたはIndicateプロパティを持っているかチェック
                    if (char.properties.notify || char.properties.indicate) {
                        log(`データ送信元を発見！(UUID: ${char.uuid})`);
                        
                        await char.startNotifications();
                        char.addEventListener('characteristicvaluechanged', handleData);
                        foundChar = true;
                        
                        connectBtn.textContent = "受信中";
                        connectBtn.style.backgroundColor = "#4CAF50";
                        log("データ受信待機中... 体重計に乗ってください");
                        
                        // 1つ見つかれば十分なのでループを抜ける（複数ある場合は調整が必要だが通常は1つ）
                        return; 
                    }
                }
            } catch (e) {
                console.log(`サービス ${service.uuid} の特性取得に失敗: ${e}`);
            }
        }

        if (!foundChar) {
            log("エラー: データ送信機能(Notify)が見つかりませんでした。");
            alert("このデバイスからはデータを取得できませんでした。別のデバイスを試してください。");
        }

    } catch (error) {
        log(`接続エラー: ${error}`);
        alert(`接続に失敗しました。\n${error}`);
    }
});

// データ受信処理
function handleData(event) {
    const value = event.target.value;
    const data = new Uint8Array(value.buffer);
    
    // ログに生データを表示（デバッグ用）
    // 配列の中身を[12, 255, 0...]のように表示
    // rawValSpan.innerText = "[" + data.join(", ") + "]";

    // データが短すぎる場合は無視
    if (data.length < 2) return;

    // --- 汎用的な数値抽出ロジック ---
    // RENPHO等は固定位置ではなく、特定のヘッダーを探す必要がある場合もあるが、
    // まずは単純な結合を試す
    
    // データ解析：多くのスケールは index 2,3 または 1,2 に数値がある
    // 決め打ちではなく、それっぽい数値を探す
    
    let rawWeight = 0;
    
    // パターンA: 2バイト目と3バイト目 (Renphoによくある)
    if (data.length > 3) {
        rawWeight = (data[2] << 8) + data[3];
    } 
    // パターンB: データが短い場合
    else if (data.length >= 2) {
        rawWeight = (data[0] << 8) + data[1]; // ビッグエンディアン仮定
    }

    rawValSpan.innerText = rawWeight; // 生の数値を表示

    // ユーザー選択の計算モードを適用
    const mode = calcModeSelect.value;
    let weight = 0;

    switch(mode) {
        case 'div20':  weight = rawWeight / 20; break; // RENPHO標準
        case 'div100': weight = rawWeight / 100; break;
        case 'div10':  weight = rawWeight / 10; break;
        case 'div1':   weight = rawWeight; break;
    }

    updateUI(weight);
}

function updateUI(weight) {
    // 異常値無視 (300kg以上や0kg以下)
    if (weight > 300 || weight <= 0) return;

    weightDisplay.innerText = weight.toFixed(2);

    // 安定判定
    if (Math.abs(lastWeight - weight) < 0.05) {
        stableCount++;
    } else {
        stableCount = 0;
        resetRank();
    }
    lastWeight = weight;

    // 約1秒安定したら確定
    if (stableCount > 8) { 
        determineRank(weight);
    }
}

function determineRank(weight) {
    // 連続読み上げ防止
    const lastSpoken = parseFloat(app.getAttribute('data-last-spoken') || 0);
    if (Math.abs(lastSpoken - weight) < 0.1) return;

    let currentRank = null;
    for (const range of RANGES) {
        if (weight < range.max) {
            currentRank = range;
            break;
        }
    }

    if (currentRank) {
        app.className = currentRank.class;
        rankDisplay.innerText = currentRank.id;

        // 読み上げテキスト作成
        const intPart = Math.floor(weight);
        const decPart = Math.round((weight % 1) * 10);
        
        let text = `${currentRank.voice}、${intPart}キロ`;
        if (decPart > 0) text = `${currentRank.voice}、${intPart}点${decPart}キロ`;

        speak(text);
        app.setAttribute('data-last-spoken', weight.toFixed(2));
    }
}

function resetRank() {
    // 安定していないときは色を戻す
    if(app.className !== 'status-waiting') {
        app.className = 'status-waiting';
        rankDisplay.innerText = '計測中...';
    }
}

function speak(text) {
    if (window.speechSynthesis.speaking) return;
    const uttr = new SpeechSynthesisUtterance(text);
    uttr.lang = "ja-JP";
    uttr.rate = 1.2;
    window.speechSynthesis.speak(uttr);
}