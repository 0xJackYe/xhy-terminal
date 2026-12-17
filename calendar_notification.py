"""Small non-activating Windows reminder. Qt coordinates are device independent."""
import datetime as dt
import webbrowser

from PySide6.QtCore import Qt, QPoint, QPropertyAnimation, QParallelAnimationGroup, QTimer, QEasingCurve
from PySide6.QtGui import QColor
from PySide6.QtWidgets import (QApplication, QWidget, QFrame, QVBoxLayout, QHBoxLayout, QLabel,
                               QPushButton, QGraphicsDropShadowEffect, QScrollArea, QSizePolicy)


class Notification(QWidget):
    after = staticmethod(QTimer.singleShot)

    def __init__(self, day, info, dark):
        super().__init__(None, Qt.Tool | Qt.FramelessWindowHint | Qt.WindowStaysOnTopHint)
        self.setAttribute(Qt.WA_TranslucentBackground)
        self.setAttribute(Qt.WA_ShowWithoutActivating)
        self.setWindowTitle("XHY  ·  今日提醒")
        self.day = day
        self.url = None
        self.motion = None
        self.closing = False
        self.ink, self.sub, self.blue, self.tint, self.rule = (
            ("#f5f5f7", "#c0c0c6", "#64b5ff", "#454548", "#545458") if dark else
            ("#1d1d1f", "#616167", "#0066cc", "#e5e5e9", "#dedee3"))
        start, end, edge = (("rgba(53,53,57,251)", "rgba(36,36,40,247)", "#535356") if dark
                            else ("rgba(255,255,255,253)", "rgba(244,244,248,246)", "#ffffff"))
        self.setStyleSheet(f"""
            QWidget {{ font-family: "Microsoft YaHei UI"; color:{self.ink}; font-size:13px; }}
            QFrame#card {{ background:qlineargradient(x1:0,y1:0,x2:0.7,y2:1,stop:0 {start},stop:1 {end});
                           border-radius:22px; border:1px solid {edge}; }}
            QLabel, QScrollArea, QScrollArea QWidget {{ background:transparent; border:none; }}
            QPushButton {{ border:none; background:{self.tint}; color:{self.ink};
                           padding:0 14px; border-radius:15px; height:30px; font-weight:500; }}
            QPushButton:hover {{ background:{self.rule}; }}
            QPushButton:focus {{ border:1px solid {self.blue}; }}
            QPushButton#open {{ color:white; background:#006bdd; font-weight:600; }}
            QPushButton#open:hover {{ background:#0058b8; }}
            QPushButton#close {{ padding:0; color:{self.sub}; font:18px 'Segoe UI'; border-radius:11px; }}
            QScrollBar:vertical {{ width:5px; background:transparent; }}
            QScrollBar::handle:vertical {{ background:{self.sub}; border-radius:2px; min-height:18px; }}
            QScrollBar::add-line:vertical,QScrollBar::sub-line:vertical {{ height:0; }}
        """)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(16, 16, 16, 16)
        self.card = QFrame(objectName="card")
        layout.addWidget(self.card)
        shadow = QGraphicsDropShadowEffect(self.card)
        shadow.setColor(QColor(0, 0, 0, 80 if dark else 50))
        shadow.setBlurRadius(27)
        shadow.setOffset(0, 5)
        self.card.setGraphicsEffect(shadow)
        body = QVBoxLayout(self.card)
        body.setContentsMargins(18, 16, 18, 16)
        body.setSpacing(12)
        head = QHBoxLayout()
        head.setSpacing(12)
        badge = QFrame()
        badge.setFixedSize(46, 48)
        badge.setStyleSheet("QFrame {background:#fff; border:1px solid #dedee4; border-radius:11px}")
        weekday = "一二三四五六日"[day.weekday()]
        week = self.label("周" + weekday, "#ca3038", 11, 600, badge)
        week.setGeometry(0, 3, 46, 16)
        number = self.label(str(day.day), "#171719", 22, 600, badge)
        number.setGeometry(0, 16, 46, 30)
        week.setAlignment(Qt.AlignCenter)
        number.setAlignment(Qt.AlignCenter)
        head.addWidget(badge)
        titles = QVBoxLayout()
        titles.setSpacing(2)
        titles.addWidget(self.label(f"{day.month} 月 {day.day} 日  ·  今日提醒", self.ink, 16, 600))
        lunar = "   ·   农历" + info["lunarFull"] if info and info.get("lunarFull") else ""
        titles.addWidget(self.label(f"星期{weekday}" + lunar, self.sub, 12))
        head.addLayout(titles, 1)
        close = self.button("×", self.dismiss, "close")
        close.setAccessibleName("关闭今日提醒")
        close.setFixedSize(22, 22)
        head.addWidget(close, 0, Qt.AlignTop)
        body.addLayout(head)
        self.scroll = QScrollArea()
        self.scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
        self.scroll.setWidgetResizable(True)
        body.addWidget(self.scroll)
        actions = QHBoxLayout()
        actions.setSpacing(8)
        self.retry = self.button("重试", None)
        self.retry.hide()
        actions.addWidget(self.retry)
        actions.addStretch()
        actions.addWidget(self.button("知道了", self.dismiss))
        actions.addWidget(self.button("打开日历", self.open_calendar, "open"))
        body.addLayout(actions)
        self.screen_area = QApplication.primaryScreen()
        self.screen_area.availableGeometryChanged.connect(self.place)
        QApplication.instance().primaryScreenChanged.connect(self.change_screen)
        self.setFixedWidth(min(400, self.screen_area.availableGeometry().width()))
        self.expiry = QTimer(self)
        self.expiry.timeout.connect(self.check_day)
        self.expiry.start(30000)

    def check_day(self):
        if dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date() != self.day:
            self.dismiss()

    def change_screen(self, screen):
        if screen and screen != self.screen_area:
            self.screen_area = screen
            screen.availableGeometryChanged.connect(self.place)
            self.place()

    def label(self, text, color, size=13, weight=400, parent=None):
        item = QLabel(parent)
        item.setTextFormat(Qt.PlainText)
        item.setText(text)
        item.setStyleSheet(f"background:transparent;border:none;color:{color};font-size:{size}px;font-weight:{weight};")
        return item

    def button(self, text, action, name=""):
        btn = QPushButton(text, objectName=name)
        btn.setCursor(Qt.PointingHandCursor)
        if action:
            btn.clicked.connect(action)
        return btn

    def open_calendar(self):
        if self.url and webbrowser.open(self.url):
            self.dismiss()

    def update_plan(self, notes, tasks, warning, url, loading=False):
        self.url = url
        group = QWidget()
        rows = QVBoxLayout(group)
        rows.setSpacing(7)
        rows.setContentsMargins(0, 1, 7, 1)

        def line(text, color, weight=400):
            item = self.label(text, color, 13, weight)
            item.setWordWrap(True)
            item.setSizePolicy(QSizePolicy.Ignored, QSizePolicy.Preferred)
            rows.addWidget(item)
        if notes:
            line(notes, self.blue, 600)
        if warning:
            line(warning, self.sub)
        if tasks:
            for task in tasks:
                line(("✓   " if task["done"] else "○   ") + task["text"],
                     self.sub if task["done"] else self.ink)
        elif not warning:
            line("正在读取今日计划…" if loading else "今天还没有安排", self.sub)
        self.scroll.setWidget(group)
        group.ensurePolished()
        self.place()

    def anchor(self):
        area = self.screen_area.availableGeometry()
        return QPoint(area.x() + area.width() - self.width(), area.y() + area.height() - self.height())

    def place(self):
        if not self.scroll.widget():
            return
        area = self.screen_area.availableGeometry()
        self.setFixedWidth(min(400, area.width()))
        rows = self.scroll.widget().layout()
        height = rows.heightForWidth(self.width() - 76)
        limit = min(236, max(50, area.height() - 178))
        self.scroll.setFixedHeight(min(limit, max(24, height + 3)))
        self.scroll.widget().setMinimumHeight(height)
        # Include the two outer insets, card padding, header, actions, gaps and border.
        # Qt can cache the previous sizeHint until the next event loop turn.
        self.setFixedHeight(32 + 32 + 48 + 30 + 24 + 2 + self.scroll.height())
        if self.closing:
            return
        if self.motion and self.motion.state() == QParallelAnimationGroup.Running:
            self.motion.stop()
            self.setWindowOpacity(1.0)
        self.move(self.anchor())

    def transition(self, opening):
        if self.motion:
            self.motion.stop()
        self.motion = QParallelAnimationGroup(self)
        dest = self.anchor()
        for name, start, end in [(b"pos", dest + QPoint(46, 0), dest), (b"windowOpacity", 0., 1.)]:
            effect = QPropertyAnimation(self, name)
            effect.setStartValue(start if opening else (self.pos() if name == b"pos" else self.windowOpacity()))
            effect.setEndValue(end if opening else start)
            effect.setDuration(360 if opening else 170)
            effect.setEasingCurve(QEasingCurve.OutQuint if opening else QEasingCurve.InCubic)
            self.motion.addAnimation(effect)
        if not opening:
            self.motion.finished.connect(self.close)
        self.motion.start()

    def present(self, on_visible):
        self.place()
        self.setWindowOpacity(0.)
        self.show()
        self.transition(True)
        self.after(80, lambda: on_visible() if self.isVisible() else None)

    def dismiss(self):
        if not self.closing:
            self.closing = True
            self.transition(False)

    def keyPressEvent(self, event):
        if event.key() == Qt.Key_Escape:
            self.dismiss()
        else:
            super().keyPressEvent(event)
