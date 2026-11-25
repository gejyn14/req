package req.support;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Supplier;
import javax.sql.DataSource;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.datasource.DelegatingDataSource;

/**
 * Records the statements one thread runs, with the rows each query returned, through a wrapper around the
 * application's DataSource. Import it into a test and wrap the work in {@link #record}.
 */
@TestConfiguration(proxyBeanMethods = false)
public class SqlRecorder {

    /**
     * The pool size of the Spring context the importing tests share (give them all {@code @TestPropertySource(properties
     * = SqlRecorder.POOL)}). Importing this makes a context of its own, and every cached context keeps its pool open on
     * the one test database: at the default 10 connections this one would take the suite past PostgreSQL's 100.
     */
    public static final String POOL = "spring.datasource.hikari.maximum-pool-size=4";

    /** One statement the recording thread prepared, and how many rows its result sets gave. */
    public static final class Recorded {
        public final String sql;
        private long rows;

        Recorded(String sql) {
            this.sql = sql;
        }

        public synchronized long rows() {
            return rows;
        }

        synchronized void row() {
            rows++;
        }

        @Override
        public String toString() {
            return rows() + " rows: " + sql.replaceAll("\\s+", " ");
        }
    }

    /** What {@link #record} saw, and the work's result. */
    public record Recording<T>(T result, List<Recorded> statements) {

        public long rows() {
            return statements.stream().mapToLong(Recorded::rows).sum();
        }

        /** The statements whose SQL contains {@code part}. */
        public List<Recorded> matching(String part) {
            return statements.stream().filter(s -> s.sql.contains(part)).toList();
        }
    }

    private static volatile Thread armed;
    private static final List<Recorded> statements = new ArrayList<>();

    /** Runs the work on this thread with recording on. */
    public static synchronized <T> Recording<T> record(Supplier<T> work) {
        synchronized (statements) {
            statements.clear();
        }
        armed = Thread.currentThread();
        T result;
        try {
            result = work.get();
        } finally {
            armed = null;
        }
        synchronized (statements) {
            return new Recording<>(result, List.copyOf(statements));
        }
    }

    @Bean
    static BeanPostProcessor recordingDataSource() {
        return new BeanPostProcessor() {
            @Override
            public Object postProcessAfterInitialization(Object bean, String name) {
                return bean instanceof DataSource ds && !(bean instanceof DelegatingDataSource) ? new RecordingDataSource(ds) : bean;
            }
        };
    }

    static final class RecordingDataSource extends DelegatingDataSource {
        RecordingDataSource(DataSource target) {
            super(target);
        }

        @Override
        public Connection getConnection() throws SQLException {
            return connection(super.getConnection());
        }

        @Override
        public Connection getConnection(String user, String password) throws SQLException {
            return connection(super.getConnection(user, password));
        }
    }

    private static Connection connection(Connection c) {
        return proxy(Connection.class, c, (method, args, result) -> {
            if (Thread.currentThread() != armed) return result;
            String m = method.getName();
            if (m.equals("prepareStatement") || m.equals("prepareCall")) return statement((PreparedStatement) result, (String) args[0]);
            if (m.equals("createStatement")) return statement((Statement) result, null);
            return result;
        });
    }

    private static <S extends Statement> S statement(S st, String sql) {
        Recorded r = new Recorded(sql == null ? "(statement)" : sql);
        synchronized (statements) {
            statements.add(r);
        }
        @SuppressWarnings("unchecked")
        Class<S> type = (Class<S>) (st instanceof PreparedStatement ? PreparedStatement.class : Statement.class);
        return proxy(type, st, (method, args, result) -> result instanceof ResultSet rs && !method.getName().equals("unwrap")
                ? proxy(ResultSet.class, rs, (m2, a2, res2) -> {
                    if (m2.getName().equals("next") && Boolean.TRUE.equals(res2)) r.row();
                    return res2;
                })
                : result);
    }

    @FunctionalInterface
    private interface After {
        Object apply(Method method, Object[] args, Object result) throws Throwable;
    }

    @SuppressWarnings("unchecked")
    private static <T> T proxy(Class<T> type, T target, After after) {
        return (T) Proxy.newProxyInstance(SqlRecorder.class.getClassLoader(), new Class<?>[] {type}, (proxy, method, args) -> {
            Object result;
            try {
                result = method.invoke(target, args);
            } catch (InvocationTargetException e) {
                throw e.getCause();
            }
            return after.apply(method, args, result);
        });
    }
}
